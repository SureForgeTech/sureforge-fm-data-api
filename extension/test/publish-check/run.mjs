// Publishes a real portal to a throwaway Linux server and checks every step from outside.
//
//   npm run publish:check        (needs Docker, ssh and about five minutes; nothing leaves this computer)
//
// The server is a container with sshd and its own Docker, reached over ssh with a fresh key as an
// ordinary user. FileMaker is the mock server in test/mock-server. Caddy issues its own certificate
// for the .localhost name, and the check trusts exactly that one. A real cloud server, a public
// certificate and a real FileMaker Server are not covered here.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import { contactFormExample } from '@fmweb/shared';
import { FmWebRuntimeGenerator } from '../../src/services/fmWebRuntimeGenerator';
import { hostedPackage, portalEnv, zipFiles } from '../../src/services/portalPackage';
import { PortalPublisher, runCommand } from '../../src/services/portalPublisher';

const extensionRoot = process.cwd();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fmweb-publish-check-'));
const name = `fmweb-publish-check-${process.pid}`;
const ADDRESS = 'portal.localhost';
const IMAGE =
  'docker:28-dind@sha256:2a232a42256f70d78e3cc5d2b5d6b3276710a0de0596c145f627ecfae90282ac';
const started = Date.now();
const passed = [];
const assert = (ok, message) => {
  if (!ok) throw new Error(message);
};
const step = async (title, run) => {
  const from = Date.now();
  const detail = await run();
  passed.push(title);
  console.log(
    `[PASS] ${title}${detail ? `  -- ${detail}` : ''} (${Math.round((Date.now() - from) / 1000)}s)`
  );
};
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const onServer = (script) => docker('exec', name, 'sh', '-c', script);
const failure = async (run) => {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('It should have failed.');
};

let mock;
let bridge;
async function main() {
  // --- FileMaker: the mock, behind a small relay the container can reach ---------------------
  mock = spawn(process.execPath, [path.join(extensionRoot, 'test/mock-server/server.mjs')], {
    env: { PATH: process.env.PATH, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const mockUrl = await new Promise((resolve, reject) => {
    let text = '';
    mock.once('exit', () => reject(new Error('The mock server did not start.')));
    mock.stdout.on('data', (chunk) => {
      text += chunk;
      const found = /http:\/\/127\.0\.0\.1:\d+/.exec(text);
      if (found) resolve(found[0]);
    });
  });
  const mockPort = Number(new URL(mockUrl).port);
  bridge = http.createServer((request, response) => {
    // Always the mock: an absolute URL in the request cannot choose another host.
    const forward = http.request(
      {
        host: '127.0.0.1',
        port: mockPort,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, host: `127.0.0.1:${mockPort}` }
      },
      (answer) => {
        response.writeHead(answer.statusCode, answer.headers);
        answer.pipe(response);
      }
    );
    forward.on('error', () => response.destroy());
    request.pipe(forward);
  });
  await new Promise((done) => bridge.listen(0, '127.0.0.1', done));
  const fileMaker = `http://host.docker.internal:${bridge.address().port}/fmi/data/vLatest`;

  // --- The server ----------------------------------------------------------------------------
  const key = path.join(work, 'id key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  docker(
    'run',
    '-d',
    '--privileged',
    '--name',
    name,
    '-e',
    'DOCKER_TLS_CERTDIR=',
    '-p',
    '127.0.0.1:0:22',
    '-p',
    '127.0.0.1:0:443',
    IMAGE
  );
  const setup = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      name,
      'sh',
      '-ec',
      `apk add -q openssh-server coreutils >/dev/null; ssh-keygen -A >/dev/null
      adduser -D -u 1001 deploy; addgroup deploy docker
      adduser -D -u 1002 other; addgroup other docker
      echo "deploy:$(head -c 24 /dev/urandom | base64)" | chpasswd 2>/dev/null
      echo "other:$(head -c 24 /dev/urandom | base64)" | chpasswd 2>/dev/null
      install -d -m 700 -o deploy /home/deploy/.ssh; cat >/home/deploy/.ssh/authorized_keys; chown deploy /home/deploy/.ssh/authorized_keys
      cp -r /home/deploy/.ssh /home/other/.ssh; chown -R other /home/other/.ssh
      /usr/sbin/sshd; for i in $(seq 30); do docker info >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1`
    ],
    { input: fs.readFileSync(key + '.pub'), encoding: 'utf8' }
  );
  assert(setup.status === 0, `The test server did not start: ${setup.stderr}`);
  const portOf = (inner) =>
    Number(docker('port', name, String(inner)).split('\n')[0].split(':').pop());
  const target = { host: '127.0.0.1', port: portOf(22), user: 'deploy', keyPath: key };
  const webPort = portOf(443);

  // --- The website ---------------------------------------------------------------------------
  const example = contactFormExample();
  const names = { name: 'LastName', email: 'Email', message: 'Notes' };
  const layout = {
    ...example.layout,
    id: 'dacaaabb-1111-4111-8111-111111111111',
    fmLayoutName: 'Contacts'
  };
  layout.objects = layout.objects.map((object, index) =>
    object.type === 'field'
      ? { ...object, fmFieldName: names[example.definition.fields[index].id] }
      : object
  );
  const definition = {
    ...example.definition,
    layoutId: layout.id,
    fields: example.definition.fields.map((field) => ({ ...field, fmFieldName: names[field.id] }))
  };
  // The exact runtime files the extension puts in a release.
  const template = await new FmWebRuntimeGenerator(
    { extensionUri: { fsPath: extensionRoot }, extensionMode: 1 },
    {},
    {}
  ).previewTemplateFiles();
  const releaseFiles = (version, title = definition.title) => {
    const files = new Map();
    for (const [file, bytes] of template) files.set(`runtime-next/${file}`, bytes);
    files.set(
      'portal.meta.json',
      Buffer.from(
        JSON.stringify({ version, builtAt: new Date(0).toISOString(), environmentId: 'default' })
      )
    );
    files.set('workspaces.json', Buffer.from('{"version":1,"workspaces":[]}'));
    files.set('intake-embeddings.json', Buffer.from('{"version":1,"intakes":{}}'));
    files.set(
      `intakes/${definition.id}.intake.json`,
      Buffer.from(JSON.stringify({ ...definition, title }))
    );
    files.set(`intake-layouts/${layout.id}.layout.json`, Buffer.from(JSON.stringify(layout)));
    return files;
  };
  const release = (version, title, change = () => {}) => {
    const files = releaseFiles(version, title);
    change(files);
    return {
      version,
      ...hostedPackage({
        files,
        version,
        formIds: [definition.id],
        site: 'default',
        address: ADDRESS
      })
    };
  };
  // A password with every character that shells and settings files treat specially.
  const staffPassword = `st'aff $HOME #1 "q" !x`;
  const settings = (password = 'testpass1') =>
    Buffer.concat([
      portalEnv({
        dataApiUrl: fileMaker,
        database: 'Sales',
        username: 'tester',
        password,
        staffPassword
      }),
      Buffer.from('FMWEB_ALLOW_INSECURE_DATA_API=1\n')
    ]);

  let ca;
  const read = (url, options = {}, body) =>
    new Promise((resolve) => {
      const request = https.request(
        url,
        {
          ...options,
          port: webPort,
          ca,
          agent: false,
          lookup: (_host, opts, done) =>
            opts.all
              ? done(null, [{ address: '127.0.0.1', family: 4 }])
              : done(null, '127.0.0.1', 4),
          headers: { ...options.headers, host: ADDRESS }
        },
        (response) => {
          let text = '';
          response.on('data', (chunk) => (text += chunk));
          response.on('end', () =>
            resolve({ status: response.statusCode, body: text, headers: response.headers })
          );
        }
      );
      request.on('error', (error) => resolve({ error: error.code }));
      request.end(body);
    });
  const probe = async (url) => {
    if (!ca) {
      try {
        ca = onServer(
          'docker exec $(docker ps -q --filter label=com.docker.compose.service=web) cat /data/caddy/pki/authorities/local/root.crt'
        );
      } catch {
        // Caddy has not made its certificate yet.
      }
    }
    return read(url);
  };
  const steps = [];
  let asked = 0;
  let accept = false;
  const replaced = [];
  const commands = [];
  const options = {
    knownHostsFile: path.join(work, 'known hosts', 'known_hosts'),
    run: (file, args, options) => {
      commands.push(args.join(' '));
      return runCommand(file, args, options);
    },
    probe,
    resolve: async () => ['127.0.0.1'],
    confirmReplace: async (_host, address) => {
      replaced.push(address);
      return true;
    },
    confirmHost: async (_host, prints) => {
      asked += 1;
      assert(
        prints.every((line) => /^[A-Z0-9-]+ SHA256:/.test(line)),
        `fingerprints: ${prints}`
      );
      return accept;
    },
    progress: (text) => steps.push(text),
    waitMs: 1000,
    attempts: 20
  };
  const publisher = new PortalPublisher(options);
  const request = (item) => ({
    target,
    site: 'default',
    owner: 'first',
    address: ADDRESS,
    formId: definition.id,
    release: item
  });
  const publish = (item, extra = {}) => publisher.publish({ ...request(item), ...extra });
  const health = async () => JSON.parse((await read(`https://${ADDRESS}/api/health`)).body);
  const page = async () => (await read(`https://${ADDRESS}/intake/${definition.id}`)).body;

  await step('an unknown server is refused until its identity is accepted', async () => {
    const error = await failure(() => publish(release('1'), { settings: settings() }));
    assert(/Nothing was sent/.test(error.message), error.message);
    assert(onServer('ls /home/deploy') === '', 'files were sent');
    accept = true;
  });
  await step('a wrong FileMaker password stops before anything goes live', async () => {
    const error = await failure(() => publish(release('1'), { settings: settings('wrong') }));
    assert(
      /did not accept the account name or password/.test(error.message),
      `${error.message}\n${error.log ?? ''}`
    );
    assert(onServer('docker ps -q') === '', 'a container is running');
    return error.message;
  });
  await step('a first start that never reaches the server leaves nothing behind', async () => {
    let late;
    const cut = new PortalPublisher({
      ...options,
      run: (file, args, given) => {
        if (!args.at(-1).includes('compose up')) return runCommand(file, args, given);
        late = args;
        return Promise.resolve({ code: 255, stdout: '', stderr: '' });
      }
    });
    const error = await failure(() =>
      cut.publish({ ...request(release('1', 'First version')), settings: settings() })
    );
    assert(!/at the same time|may be online/.test(error.message), error.message);
    const start = await runCommand('ssh', late, { timeoutMs: 60_000 });
    assert(start.code !== 0 && onServer('docker ps -q') === '', 'the late start was accepted');
    assert(
      onServer('find /home/deploy/fmweb -name portal.env') === '',
      'the password stayed on the server'
    );
    return error.message;
  });
  await step('the first publish goes online and passes its check', async () => {
    const { url } = await publish(release('1', 'First version'), {
      settings: settings(),
      secrets: ['testpass1', staffPassword]
    });
    assert(asked === 2, `asked ${asked} times`);
    assert(url === `https://${ADDRESS}/intake/${definition.id}`, url);
    assert((await health()).version === '1', 'wrong version');
    assert((await page()).includes('First version'), 'wrong page');
    return url;
  });
  await step('passwords stay out of commands, images and release folders', async () => {
    assert(
      !commands.some((line) => line.includes('testpass1') || line.includes(staffPassword)),
      'a command held a password'
    );
    assert(
      onServer('stat -c "%a %U" /home/deploy/fmweb/default/releases/1-*/portal.env') ===
        '600 deploy',
      'settings are readable'
    );
    assert(
      // The runtime's own tests name the mock server's sample password.
      onServer(
        `cd /home/deploy/fmweb/default/releases && find . -type f ! -name '*.test.ts' ! -name portal.env -exec grep -lE "testpass1|st'aff" {} +; true`
      ) === '' && onServer('find /home/deploy/fmweb/default/releases -name compose.yaml') !== '',
      'a release holds the password'
    );
    assert(
      !onServer('docker history --no-trunc $(docker images -q fmweb-default)').includes(
        'testpass1'
      ),
      'an image holds it'
    );
  });
  await step('only the web server is reachable, and the portal is not root', async () => {
    const ports = onServer(
      'docker ps --format "{{.Label \\"com.docker.compose.service\\"}} {{.Ports}}"'
    );
    assert(/^portal 3000\/tcp$/m.test(ports), ports);
    assert(
      onServer('docker exec fmweb-default-portal-1 id -u') === '1000',
      'the portal runs as root'
    );
    return ports.replace(/\n/g, ' | ');
  });
  await step('a visitor submits the form and FileMaker has the record', async () => {
    const last = `Check ${process.pid}`;
    // The same request the form page sends from a browser.
    const sent = await read(
      `https://${ADDRESS}/api/intake/${definition.id}`,
      {
        method: 'POST',
        headers: { origin: `https://${ADDRESS}`, 'content-type': 'application/json' }
      },
      JSON.stringify({
        submissionId: crypto.randomUUID(),
        values: {
          name: last,
          email: 'visitor@example.com',
          message: 'Hello from the publish check'
        }
      })
    );
    const log = await (await fetch(`${mockUrl}/__admin/state`)).text();
    assert(sent.status === 201, `status ${sent.status}: ${sent.body?.slice(0, 600)}`);
    const basic = 'Basic ' + Buffer.from('tester:testpass1').toString('base64');
    const base = `${mockUrl}/fmi/data/vLatest/databases/Sales`;
    const token = (
      await (
        await fetch(`${base}/sessions`, {
          method: 'POST',
          headers: { authorization: basic, 'content-type': 'application/json' },
          body: '{}'
        })
      ).json()
    ).response.token;
    const found = await (
      await fetch(`${base}/layouts/Contacts/_find`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: [{ LastName: `==${last}` }] })
      })
    ).json();
    assert(
      found.response?.data?.length === 1,
      `no record: ${JSON.stringify(found.messages)} ${log.slice(0, 200)}`
    );
    return `record ${found.response.data[0].recordId}`;
  });
  await step('publishing again keeps the server’s settings', async () => {
    const sum = (version) =>
      onServer(`cat /home/deploy/fmweb/default/releases/${version}-*/portal.env | sha256sum`);
    const before = sum(1);
    // As long as the first title: a build that reuses files by their size would show the old one.
    await publish(release('2', 'Newer version'), { live: '1' });
    assert(
      (await health()).version === '2' && (await page()).includes('Newer version'),
      'wrong version'
    );
    assert(sum(2) === before, 'settings changed');
    assert(
      onServer('ls /home/deploy/fmweb/default/releases/*/portal.env').split('\n').length === 1,
      'an earlier version kept the password'
    );
  });
  await step('a publish that stops halfway leaves the live sign-in alone', async () => {
    const sum = () =>
      onServer('cat /home/deploy/fmweb/default/releases/2-*/portal.env | sha256sum');
    const before = sum();
    const stopped = new AbortController();
    const cut = new PortalPublisher({
      ...options,
      signal: stopped.signal,
      progress: (text) => /Building/.test(text) && stopped.abort()
    });
    await failure(() =>
      cut.publish({ ...request(release('6', 'Stopped')), settings: settings('another') })
    );
    assert(sum() === before && (await health()).version === '2', 'the live version changed');
  });
  await step('another sign-in name cannot replace or stop the website', async () => {
    const other = { ...target, user: 'other' };
    for (const owner of ['first', 'second']) {
      const error = await failure(() =>
        publish(release('7', 'Other account'), { target: other, owner, settings: settings() })
      );
      assert(/started with another sign-in name/.test(error.message), error.message);
    }
    assert(replaced.length === 0 && (await health()).version === '2', 'the website changed');
  });
  await step(
    'a connection lost after the start asks for the sign-in on the next publish',
    async () => {
      const cut = new PortalPublisher({
        ...options,
        run: (file, args, given) =>
          args.at(-1).includes('touch history owner')
            ? Promise.resolve({ code: 255, stdout: '', stderr: '' })
            : runCommand(file, args, given)
      });
      const lost = await failure(() =>
        cut.publish({ ...request(release('8', 'Unrecorded')), settings: settings() })
      );
      assert(/could not save its publishing history/.test(lost.message), lost.message);
      assert((await health()).version === '8', 'the new version is not online');
      const quiet = await failure(() => publish(release('9', 'Unsure'), { live: '2' }));
      assert(/did not finish/.test(quiet.message), quiet.message);
      const back = await failure(() => publisher.undo(target, 'default', 'first', '2'));
      assert(/did not finish/.test(back.message), back.message);
      await publish(release('2', 'Newer version'), { settings: settings() }).catch((error) =>
        assert(/already online/.test(error.message), error.message)
      );
      onServer(
        'cd /home/deploy/fmweb/default/releases/2-* && docker compose up -d --no-build --wait >/dev/null 2>&1'
      );
      assert((await health()).version === '2', 'the recorded version is not back');
    }
  );
  await step('a version that cannot start is replaced by the one before', async () => {
    const broken = release('3', 'Broken', (files) =>
      files.set('intake-embeddings.json', Buffer.from('{'))
    );
    broken.files.set(
      'compose.yaml',
      Buffer.from(
        broken.files
          .get('compose.yaml')
          .toString()
          .replace('/api/health', '/nowhere')
          .replace('retries: 24', 'retries: 2')
      )
    );
    // Another account checks its own FileMaker sign-in at the same moment.
    onServer(
      'docker run -d --name other-check --label com.docker.compose.project=fmweb-default --label com.docker.compose.service=portal --label com.docker.compose.oneoff=True --label com.docker.compose.project.working_dir=/home/other/fmweb/default/releases/1 --entrypoint sleep $(docker images -q fmweb-default | head -n 1) 600'
    );
    const error = await failure(() => publish(broken, { live: '2' }));
    onServer('docker rm -f other-check');
    assert(
      /previous version is running again/.test(error.message),
      `${error.message}\n${error.log ?? ''}`
    );
    assert((await health()).version === '2', 'the previous version is not back');
    return error.message;
  });
  await step('undo returns to the first version and keeps the receipts', async () => {
    const receipts = () =>
      onServer(
        'docker exec fmweb-default-portal-1 sh -c "find /portal/.fmweb-intake-state -type f | wc -l"'
      );
    const before = receipts();
    assert(Number(before) > 0, 'no receipts to keep');
    let identity = '';
    const undoing = new PortalPublisher({
      ...options,
      run: async (file, args, given) => {
        const result = await runCommand(file, args, given);
        identity ||= /^id=(.*)$/m.exec(result.stdout)?.[1] ?? '';
        return result;
      }
    });
    const undone = await undoing.undo(target, 'default', 'first', '2');
    assert(/^[a-f0-9]{8,}$/.test(identity), `the earlier version was not identified: ${identity}`);
    assert(undone.version === '1', 'wrong version');
    assert(undone.formId === definition.id, `wrong form: ${undone.formId}`);
    assert(
      (await health()).version === '1' && (await page()).includes('First version'),
      'wrong page'
    );
    assert(receipts() === before, 'receipts were lost');
    const error = await failure(() => publisher.undo(target, 'default', 'first', '1'));
    assert(/no earlier version/.test(error.message), error.message);
  });
  await step('two publishes at the same moment cannot undo each other', async () => {
    let met = false;
    const late = new PortalPublisher({
      ...options,
      run: async (file, args, given) => {
        if (!met && args.at(-1).includes('compose up')) {
          met = true;
          await publish(release('11', 'Quicker one'), { live: '1' });
        }
        return runCommand(file, args, given);
      }
    });
    const error = await failure(() =>
      late.publish({ ...request(release('10', 'Slower one')), settings: settings() })
    );
    assert(/at the same time/.test(error.message), error.message);
    assert(
      (await health()).version === '11' && (await page()).includes('Quicker one'),
      'the quicker publish was replaced'
    );
  });
  await step(
    'another project replaces the website only after a yes, and undo cannot mix them',
    async () => {
      const quiet = await failure(() => publish(release('5', 'Other'), { owner: 'second' }));
      assert(/another project/.test(quiet.message), quiet.message);
      assert(replaced.length === 0 && (await health()).version === '11', 'it was replaced unasked');
      await publish(release('5', 'Other project'), { owner: 'second', settings: settings() });
      assert(replaced[0] === ADDRESS, `asked about ${replaced}`);
      assert((await page()).includes('Other project'), 'wrong page');
      assert(
        onServer('wc -l < /home/deploy/fmweb/default/history').trim() === '1',
        'mixed history'
      );
      const mine = await failure(() => publisher.undo(target, 'default', 'first', '1'));
      assert(/Undo it from there/.test(mine.message), mine.message);
      const theirs = await failure(() => publisher.undo(target, 'default', 'second', '5'));
      assert(/no earlier version/.test(theirs.message), theirs.message);
    }
  );
  // Each waits just before its first start until the other is there too.
  const together = (count) => {
    let waiting = 0;
    let open;
    const all = new Promise((done) => (open = done));
    return () => {
      let first = true;
      return async (file, args, given) => {
        if (first && args.at(-1).includes('compose up')) {
          first = false;
          if (++waiting === count) open();
          await all;
        }
        return runCommand(file, args, given);
      };
    };
  };
  const oneWinner = async (publishes) => {
    const results = await Promise.allSettled(publishes);
    const lost = results.filter(({ status }) => status === 'rejected');
    assert(lost.length === 1, `${results.length - lost.length} publishes say they are online`);
    assert(/at the same time/.test(lost[0].reason.message), lost[0].reason.message);
    return results.findIndex(({ status }) => status === 'fulfilled');
  };
  await step('of two publishes that start together exactly one goes online', async () => {
    const run = together(2);
    const winner = await oneWinner(
      ['12', '13'].map((version) =>
        new PortalPublisher({ ...options, run: run() }).publish({
          ...request(release(version, `Together ${version}`)),
          owner: 'second',
          settings: settings()
        })
      )
    );
    const version = ['12', '13'][winner];
    assert((await health()).version === version, 'the website is not the one that says so');
    assert(
      onServer('head -n 1 /home/deploy/fmweb/default/history').startsWith(`${version}-`),
      'the history names another version'
    );
  });
  await step('a publish that starts during the check of another takes over cleanly', async () => {
    let met = false;
    const early = new PortalPublisher({
      ...options,
      run: async (file, args, given) => {
        if (!met && args.at(-1).includes('touch history owner')) {
          met = true;
          await publish(release('15', 'Later one'), { owner: 'second', settings: settings() });
        }
        return runCommand(file, args, given);
      }
    });
    const error = await failure(() =>
      early.publish({
        ...request(release('14', 'Earlier one')),
        owner: 'second',
        settings: settings()
      })
    );
    assert(/at the same time/.test(error.message), error.message);
    assert((await health()).version === '15', 'the later publish is not online');
    await publish(release('16', 'After both'), { owner: 'second', live: '15' });
    assert((await health()).version === '16', 'the server is stuck');
  });
  await step('the same version sent twice at once never mixes two sign-ins', async () => {
    const other = Buffer.concat([settings(), Buffer.from('# other window\n')]);
    const starts = (args) => args.at(-1).includes('echo "$4" >"$d/turn"');
    // Before the first window starts its version, `meanwhile` happens in the second one.
    const overtaken = async (same, meanwhile) => {
      let met = false;
      const early = new PortalPublisher({
        ...options,
        run: async (file, args, given) => {
          if (!met && starts(args)) {
            met = true;
            await meanwhile();
          }
          return runCommand(file, args, given);
        }
      });
      const error = await failure(() =>
        early.publish({ ...request(same), owner: 'second', settings: settings() })
      );
      assert(met && /at the same time/.test(error.message), error.message);
    };
    const live = async (version) => {
      assert((await health()).version === version, `version ${version} is not online`);
      const env = onServer(`cat /home/deploy/fmweb/default/releases/${version}-*/portal.env`);
      assert(env.includes('# other window'), 'the live version has the wrong sign-in');
    };
    const first = release('17', 'Sent twice');
    await overtaken(first, () => publish(first, { owner: 'second', settings: other }));
    await live('17');

    // Now the second window has sent its sign-in, but starts only after the first one gave up.
    const second = release('18', 'Sent twice again');
    let late;
    let go;
    await overtaken(second, async () => {
      const mayGo = new Promise((resolve) => (go = resolve));
      await new Promise((ready, failed) => {
        late = new PortalPublisher({
          ...options,
          run: async (file, args, given) => {
            if (starts(args)) {
              ready();
              await mayGo;
            }
            return runCommand(file, args, given);
          }
        }).publish({ ...request(second), owner: 'second', settings: other });
        late.catch(failed);
      });
    });
    assert((await health()).version === '17', 'a version with a mixed sign-in went online');
    go();
    await late;
    await live('18');
    assert(
      onServer(
        'find /home/deploy/fmweb/default/releases -maxdepth 2 -name "portal.env*" | wc -l'
      ).trim() === '1',
      'a sign-in stayed behind'
    );
  });
  await step('a version that runs unrecorded keeps the sign-in it started with', async () => {
    const same = release('19', 'Not recorded');
    const unrecorded = new PortalPublisher({
      ...options,
      run: async (file, args, given) =>
        args.at(-1).includes('touch history owner')
          ? { code: 1, stdout: '', stderr: '' }
          : runCommand(file, args, given)
    });
    const send = (by, env) =>
      failure(() => by.publish({ ...request(same), owner: 'second', settings: env }));
    const error = await send(unrecorded, settings());
    assert(/could not save its publishing history/.test(error.message), error.message);
    const sum = () =>
      onServer('cat /home/deploy/fmweb/default/releases/19-*/portal.env | sha256sum');
    const before = sum();
    const other = Buffer.concat([settings(), Buffer.from('# other window\n')]);
    const again = await send(publisher, other);
    assert(/already online/.test(again.message), again.message);
    // The server refuses too, when the version came up only after it was looked at.
    const unseen = new PortalPublisher({
      ...options,
      run: async (file, args, given) => {
        const result = await runCommand(file, args, given);
        return { ...result, stdout: result.stdout.replace(/^running=.*$/m, '') };
      }
    });
    const refused = await send(unseen, other);
    assert(/at the same time/.test(refused.message), refused.message);
    assert(sum() === before && (await health()).version === '19', 'the live sign-in changed');
    await publish(release('20', 'Recorded again'), { owner: 'second', settings: settings() });
    assert((await health()).version === '20', 'the server is stuck');
  });
  await step('two accounts on an empty server cannot take each other down', async () => {
    onServer(
      'cd /home/deploy/fmweb/default/releases/18-* && docker compose down >/dev/null 2>&1; rm -rf /home/deploy/fmweb /home/other/fmweb'
    );
    const run = together(2);
    const winner = await oneWinner(
      ['deploy', 'other'].map((user, index) =>
        new PortalPublisher({ ...options, run: run() }).publish({
          ...request(release(String(19 + index), `From ${user}`)),
          target: { ...target, user },
          owner: user,
          settings: settings()
        })
      )
    );
    assert((await health()).version === String(19 + winner), 'the winner is not online');
  });
  await step('the ZIP opens with standard tools and Compose accepts it', async () => {
    const files = hostedPackage({
      files: releaseFiles('4'),
      version: '4',
      formIds: [definition.id],
      site: 'default'
    }).files;
    const zip = path.join(work, 'portal.zip');
    fs.writeFileSync(zip, zipFiles(files, 'portal'));
    execFileSync('unzip', ['-q', zip, '-d', work]);
    for (const [file, bytes] of files)
      assert(fs.readFileSync(path.join(work, 'portal', file)).equals(bytes), `${file} differs`);
    fs.writeFileSync(path.join(work, 'portal', 'portal.env'), settings());
    const config = JSON.parse(
      execFileSync('docker', ['compose', 'config', '--format', 'json'], {
        cwd: path.join(work, 'portal'),
        encoding: 'utf8'
      })
    );
    assert(
      config.services.portal.environment.FMWEB_STAFF_ACCOUNTS ===
        `staff=${staffPassword}:edit`.replaceAll('$', '$$$$') ||
        config.services.portal.environment.FMWEB_STAFF_ACCOUNTS === `staff=${staffPassword}:edit`,
      config.services.portal.environment.FMWEB_STAFF_ACCOUNTS
    );
    return `${files.size} files, ${Math.round(fs.statSync(zip).size / 1024)} KB`;
  });
}

let failed;
try {
  await main();
} catch (error) {
  failed = error;
  console.error(`[FAIL] after "${passed.at(-1) ?? 'setup'}": ${error.stack}\n${error.log ?? ''}`);
} finally {
  mock?.kill();
  bridge?.close();
  spawnSync('docker', ['rm', '-f', '-v', name], { stdio: 'ignore' });
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`${passed.length} steps passed in ${Math.round((Date.now() - started) / 1000)}s.`);
process.exitCode = failed ? 1 : 0;
