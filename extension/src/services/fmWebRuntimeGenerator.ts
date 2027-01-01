import { createHash, randomBytes } from 'crypto';
import { access, chmod, lstat, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'fs/promises';
import path from 'path';

import * as vscode from 'vscode';

import {
  assertSafeOutputFolder,
  GENERATED_MARKER,
  GenerationSkippedError,
  refuseSymlink,
  writeGeneratedFiles
} from './generatedFileWriter';
import { readLayoutFile } from '../fmweb/layoutSchema';
import { renameReplacing } from '../utils/renameReplacing';
import type { Logger } from './logger';
import type { FmWebProjectService } from './fmWebProjectService';

interface TemplateCopySummary {
  created: string[];
  skipped: string[];
  /** Managed files that were refreshed from an older template version. */
  updated: string[];
  /** Managed files left alone because they were edited; the preview may not work until updated. */
  needsManualUpdate: string[];
  outputRoot: string;
}

interface GeneratedLayoutSummary {
  id: string;
  name: string;
  sourcePath: string;
  outputPath: string;
}

/** Values that are safe to write to a `.env` line: no whitespace, quotes or line breaks. */
const SAFE_ENV_VALUE = /^[A-Za-z0-9:/._~%+=@-]+$/;

/**
 * The repository's own quality-gate tooling. A generated FM Web app runs its own tests but does
 * not lint itself, so it needs neither these scripts nor these packages; before this repository
 * grew its own gates, generated apps shipped neither. They are therefore removed from every
 * manifest the generator writes, and nothing else is: the app keeps its `test` script and its
 * runtime dependencies.
 */
export const MONOREPO_ONLY_TOOLING = {
  scripts: ['lint', 'test:coverage'],
  devDependencies: [
    'eslint',
    '@eslint/js',
    '@typescript-eslint/parser',
    '@typescript-eslint/eslint-plugin',
    'eslint-config-prettier',
    'globals'
  ]
} as const;

interface PackageManifest {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * The manifest of a generated app: the template manifest without the repository's own quality-gate
 * tooling. Keys that the template does not have are not added, and the order of the remaining keys
 * is kept, so a generated manifest stays byte-for-byte the one earlier releases shipped.
 */
export function withoutMonorepoTooling(pkg: PackageManifest): PackageManifest {
  const result: PackageManifest = { ...pkg };
  if (pkg.scripts) {
    const scripts = { ...pkg.scripts };
    for (const name of MONOREPO_ONLY_TOOLING.scripts) {
      delete scripts[name];
    }
    result.scripts = scripts;
  }
  if (pkg.devDependencies) {
    const devDependencies = { ...pkg.devDependencies };
    for (const name of MONOREPO_ONLY_TOOLING.devDependencies) {
      delete devDependencies[name];
    }
    result.devDependencies = devDependencies;
  }
  return result;
}

/** Version stamped on managed files in the generated app. */
export const RUNTIME_TEMPLATE_VERSION = 48;
const MANAGED_MARKER = /^(?:\/\/|\/\*) fmweb-managed: runtime template v(\d+)/;

/**
 * Files of the runtime template that the extension owns and keeps current in apps that were
 * generated earlier: the bridge client and the code that hands it the address and token. Each
 * value lists SHA-256 hashes (line endings normalised) of the shipped versions that had no
 * version marker, so an unmodified old copy can be recognised and refreshed safely.
 *
 * A hash is of the file as it lies in a GENERATED app, which is not always the template file:
 * the generator rewrites `package.json` (the shared dependency) and `vitest.config.ts` (the
 * shared alias) on the way out. An app generated before a rewrite carries the older form, and an
 * app generated after it carries the rewritten one, so both forms of a rewritten file belong
 * here. The hash of the raw template file in use is appended at runtime, so it does not.
 */
export const MANAGED_TEMPLATE_FILES: Record<string, string[]> = {
  'app/api/portal/[id]/route.ts': [
    '4f922c1a549c9ff3581bd4c6b26c173ad614176ddf2f4c01b291b32da21120a4',
    '2438cd10c4f29ec840a9a3f08ba9d49a1852a6ae4c87b23bde8c80d457c9ba37',
    '4dd73d58a6f6969f5bc83a25011e4abb94756bfcc3c167a610fc896ab1c36645'
  ],
  'app/api/portal/[id]/record/[recordId]/route.ts': [
    '4e608a14fd5c4bbccf1a4c124dea70a1e4025c47d99c35d0322ca590aec2d4d0',
    '1b11b703d910c60364d40d90dace6e29b7e0680c3cff2dfb37f04d9497120ad6',
    '1f74c19450a8b9e5313504a90046283ae77925cac0a0eae06e93cb95c1de5fc4'
  ],
  'app/api/portal/[id]/sign-in/route.ts': [],
  'app/portal/[id]/customer-sign-in.tsx': [],
  'lib/customer-session.ts': [],
  'app/api/staff/[id]/signature/route.ts': [],
  'app/intake/[id]/signature-field.tsx': [],
  // Keep older hashes so only untouched deployment files can refresh on upgrades.
  'package-lock.json': [
    '68aa133efdb2cfae96d81c2f4c2c395cef73b47247caf73b6c1d14c00e09de32',
    '7f2fc09e85264c8ad360dbe37eb0ae33bd0376b6aafbb72da9aa9d4f3f7d1006'
  ],
  Dockerfile: [
    '77e30226b54466a0f31c33a18f0b0c798d9fd54730882243941d87d5a20a73e4',
    '23c4b8119c86cd928529157b83785454ca5e245b938af904750c097afd7c721d',
    '6caad90610dc33ba2f707fe67b3eee1b83c9c2f869c58d4e280b5ceada97ae4b',
    '72392ed49f9ba99bc34561d4cfe66b725431f200f6e5be1227dc40d838799981'
  ],
  'Dockerfile.dockerignore': [
    'f6135d69728e43a0427d2ebf343ec25e2780ed3bff42a4150408b7dd9a3c9994',
    'f904d75dce6763c747ce82207ac7ac825555a4048cbfcc019a5e858f22776c2b',
    '6d9fa9a497f19a0e4fae9a728036118594042ba6f9b6ef19eb2a4ee83fc7dcff'
  ],
  'app/api/health/route.ts': [],
  'app/portal/[id]/record/[recordId]/page.tsx': [
    'cd3ba949e4a55d271d109260b7c21b461ef3bd4aab555accf3cce8a29b9ac571',
    '175e0b39f0e739fe8eaadded76a926f41ff2a3297f8ded7b6826594304e2e0f7',
    '8934fcd1bac2ffd4002274f8cf82db3e14bd179118d8c641bf2948ad5279f41a'
  ],
  'app/portal/[id]/page.tsx': [
    '56aac1580a811ee362830179bee6db57b57ffdf89b38769ac95dffef7cc2e493',
    '7f9bd4f35e5a4d66368649e24f780dc64d997dcd91ce32bbfaab70d2298d462c',
    'f9ae9d6132b8eef6465fea70a17e63ee161eb4fdcbc9ec9db8d36f3395280c3d'
  ],
  'lib/file-upload.ts': ['f87f17a108b8f08c8e3182b15c468daa890ea43ca6832a5b1f49ff615e334752'],
  'lib/filemaker-intake-adapter.ts': [
    '26d259d3f7b7dc7ffbbe2fbc20b89667f316e381f642810b9e72c8b0fa3c5d3b'
  ],
  'lib/intake-registry.ts': ['96f09d2453081ddf04c75ea59ea974780b74b81d8eeb5e4a4b71b5234cef6475'],
  'app/page.tsx': ['25d7453646fc8ea2cf35bdab4af3730a2aed7886928f69b404e409d165e5493c'],
  'lib/portal-style.ts': [],
  'lib/portal-source.ts': ['6b5d7555cd75a47556a970f83b677b5526bfe02c4d939018fa15712a47b9d60e'],
  'lib/portal-views.ts': ['d3fe18876c4e79e5bc6448509018eb18dc40a903e78ccb15b714c29bfc47f361'],
  'app/intake/[id]/page.tsx': ['8120f34707a46ad7fc81f929e5af991882f96c5a90968aeb921e08929e5e1354'],
  'app/intake/[id]/intake-form.tsx': [
    '5881a293bd68c98d7c061f236d200e12ada6b6b88dbce23c14f468b5c1680ff6'
  ],
  'app/staff/[id]/page.tsx': ['2a60e18da79fdb5814323f1d4189978dc7f6f1cc43625217a738c5f57a331c6d'],
  'lib/intake-rate-limit.ts': [],
  'lib/hosted-intake-ledger.ts': [],
  // These files first received a managed marker in template 26.
  'next.config.ts': ['e297a1076834d43ac040a318681bc59aafcd06933d92cce7dc938a421f967c17'],
  'preview-server.mjs': [
    '45e630129da3c6eab9e9596f53f288f82e6cb174a8ec9a2824d7fbf563408fcf',
    'a5fa01ce2b819554f01d3e7295041bcf11fb6d5a1fef57e262a6d79ad73d430e',
    'e0d5e2fe83f3390d427b11ca99b4a036878c16199e4690bbb8f16b5ba6b7a78c'
  ],
  'lib/preview-gate.mjs': [
    'b94e2cd6f440c274c5a9f230c088d1287f718ffc397ecab4caae3e5f544c9ec0',
    'b442c8b5b454cea273eb91ce9e1f298a1d91c734d4c7a1a41ed274fe50fe5575',
    '7a6eb5b56197ae231a12771943b415977ddb56e1f64f2c20d907b5caa1521fdc'
  ],
  'lib/confirmation.ts': ['eccfd1e07dc1a38521d4675346fe778e70c07dbd392c39f4cb2fae8d9c77bfa3'],
  'lib/mail.ts': ['ca5266a460c9520363eee349c71659dceb70d66763be75be99cd962c649c7a03'],
  'app/api/intake/[id]/upload/route.ts': [
    'af8634d4f319c967dadb4a419b5534705b8b1f9572a76aa346b43ace56c41009',
    '47ff26d49bd7300196b4e125c9d32259e687f467f3c2e235d17366aad24ef08e'
  ],
  'lib/protective-headers.mjs': [],
  'lib/protective-headers.d.mts': [],
  // Unmarked until 1.11.1; this is the copy 1.10.0 and 1.11.0 shipped, refreshed when unedited.
  'lib/intake-submission.ts': ['2bf2a5ad3acb5e8883c26695d1d4ac2c49902e4a394366e6e5772f0ca05a0f02'],
  // Unmarked until 1.11.1. Only the 1.11.0 copy is refreshed: an app from an earlier version
  // has older companion files the new route does not match.
  'app/api/intake/[id]/route.ts': [
    'f9bea4addcc59f6f72e48a64305ceef52f7ddd6bbf5bb6a9dc25d480cad5a4f6'
  ],
  'app/api/intake/[id]/validate-page/route.ts': [],
  'app/api/staff/[id]/route.ts': [],
  'app/staff/[id]/staff-app.tsx': [],
  'lib/filemaker-data-api.ts': [],
  'lib/filemaker-deploy.ts': [],
  'lib/filemaker-staff-adapter.ts': [],
  'lib/staff-grid.ts': [],
  'lib/staff-session.ts': [],
  'lib/staff-workspaces.ts': [],
  'app/workspaces/page.tsx': [],
  'app/workspaces/[id]/page.tsx': [],
  'app/api/bridge/[route]/route.ts': [],
  'lib/preview-security.ts': [],
  'proxy.ts': [],
  'package.json': [
    '01f94b699e9d6c9939b2bb1a49028f028c7ba29e2f9f53bd2160318edbecb991',
    '6d184961fb6759b90115ff94d15dac9455b401917d2d1527b7d3b98531b67ee8',
    'c170e5afd10b11e6a02c5914756407fce984f6d925766c0a68077cd0515af9b8',
    'd34857f30034d25a7e99534409b0c92311a77c73a1c3cf8ebef16cf5df6be258',
    'ccc47856df9562b307f16fcdcce8505b0ad72c8c3e5ec29ba66c906d79ea936e',
    '9045c17af4565e76b46df29dbbed9c4a15d7747c5c2dc28ebf268fbf3543c9a5',
    'f7a732254c8e9214fec1bb1871e10e46ad50e394e44097409be7ce89c53f31ce',
    '88151dafb5ffe032e8c1105614361126df43671cee33cc4ab45fca43767e23ff',
    'e3da20bf97629451c967d454a1fc83b7fd2ab16b2d426799855a2c2596c660f6',
    '1899fff482d0b6f61e4b647a1a6774fcdf8bc8924f8d3e9eefa4520e0d2a8086',
    'edacdedba7981a35a11ce9635929063cb26e52f76339df42795bed8827a643e7',
    '6e1e04a3d59eac2a0a97052370e49695f057798eeaed5360147dd4094ec44d2c'
  ],
  'vitest.config.ts': [
    // The raw template file, which is what an app generated before the shared alias was rewritten
    // carries. The raw file of the template in use is appended at runtime, not listed here.
    'c2bd4b81a42becfbb5fa2fc55aee8c57943590ed9ec79c17082731f78a59b949',
    // The rewritten copy an app generated before the test config gained its coverage block has.
    '64750770206792d2d1373c5de4c2984417c296f345425ba4ab065f4229081f02',
    // The rewritten copy this release makes.
    'bc61824030aa0581801925376a7bfaaf4ead07a33876a7c88eb18764750cd53d',
    // The rewritten copy this release makes after updating runtime coverage floors.
    '7465a2f493e46401bdd3e4828ffbf71530cd0c32be8befde1c29ea5a80f47070',
    // The rewritten copy this release makes after reporting coverage on a failing run.
    'dbac47440f6ed73872e8171e6b8840cd53b9e9c0247f9cd742bb67bfb4c1bd9b'
  ],
  'app/styles.css': ['ed5fdbfd2e42b6e952332bc74a1ddbeefe9d831493d72b567e8832bf98c4c6f8'],
  'app/layouts/[id]/page.tsx': [
    '0da7442c0152dd6bc59d53741a7bca633723afad470e5afb095e73590412b266',
    '645ed91229d76841ea407279e6d0472f9d8af64dd3dcd4313c7aa566789ae814'
  ],
  'lib/bridge-client.ts': ['5498ff7031a1e12b4c74b1d1a5d8c08f286754732f5c26006760f8ea95d58d1f'],
  'lib/runtime-data.ts': ['3e382ec9f700d98c480e30fa714f1fdb322a758b3d71b431ef07624c37b400aa'],
  'lib/runtime-behavior.ts': ['6d5794b937c78c15a1a2f97ab4fec42d88f9a6fb0d366c6d0625c80aad8cef95'],
  'app/layouts/[id]/runtime-layout-client.tsx': [
    'c640219eb6fd4fdd673f0a4e1982545774af0a40a0007ca51caa1f0ebd3de2e0',
    'f1638379856babcb38394bc83b0a77eb46b757f8eab54501b469a93bee447668'
  ]
};

/**
 * SHA-256 hashes (line endings normalised) of every version of each managed file that the
 * extension shipped WITH a version marker. A copy that carries an older
 * marker is only refreshed when it matches one of these; otherwise the user edited it (the marker
 * line survives an edit) and it is left alone and reported. Bump RUNTIME_TEMPLATE_VERSION when
 * starting the next template revision. When releasing it, add the final hashes and keep the
 * older entries. Also recognize the prior v28 copies generated from main before release.
 */
export const SHIPPED_MARKED_HASHES: Record<string, string[]> = {
  'lib/staff-workspaces.ts': [
    '1c763b1cc4dfab149b499e77964a30d4f72da12fb0ab2823a8a23040c97be26b',
    '0797a863ff785f74291474547669965b92b708654642baf5c62989f2d0c3dbdb',
    '1aad1042fac277a921f33097cfa8d1f2ad4ffa03013e7b5251044a5a4846d8ea',
    '2bbbc13665b28426f836e3b880f78c96510a708fc21c8c0365889070f3c6eedc',
    '04739c9d934f768b49c1ab22980325f278e317b0c15d0001de421f140dc38aa3',
    '39c099a7e58c891325ddf587bb9ee4e4e0f28bf00e83efda565e994111daaedd',
    'f984201cb789cfbc989953da2c52a302ca31c2bf9c29ae71b61e37f4c817b26b',
    'd1860eed38b9e69d741e2408130dabb70d95d736f620257ab61595e9564b2b5d',
    'b4be42ddec2ba5b1c64368fd90ac9e368aec701aeedb2712342e89f5403079f5',
    '39ff5b5884843713d5771dd86a49a680b5ede4a0a78a26bdf40bf8dd922aedaa',
    '7cb901e2ab37551b30a68e6f433167e064251eb5c30dc851a8dc0126248f145c'
  ],
  'app/workspaces/page.tsx': [
    'cc63fef267275e83a5cd86f5a3674b772923cc446b37b70c5e1aa2f50434b142',
    'd1410e201099896c81aefe30f6116a9cf37d9cd3ac199c84431bcdeda9b5df5e',
    '67e622468f246c2977b08dbf1f02ff70ab9625ce48cf8aafd28ad06336bf4fa7',
    '71e269ac9e94fe36a7b2629f74d7e29291d1fd8b022fc965f0ae86e6a0ab5b73',
    'cf3dbbbd75d9173ef3f889387165b9cf5a0a73cce3acc6f9ebad9bf167e89b87',
    '23e33dd92865db5e24af77c46c4424fc07aadcac4cf917d1b7d51608943950af',
    '07a3113fba0ab98168dd6c1135d66f1a6973579ad8bb250dad4ce9802605c2d5',
    'f3d4e25cb77a612eb8a68feff232cd6356a7d9535febebcf30683ae479e24f4a',
    '581809b99231ef7e1a7167c35204ba61a69ccc0ae65f15e45455c0ee90d39d2d',
    '1426c0ad45aeba935bd3211e906ef39b7a5937538169ccc8641948b89af137da',
    '2405ed4a4ea875fb579e3f0ebb23fd38c6ec345ccc8e1c3c513c8714ed5d4417'
  ],
  'app/workspaces/[id]/page.tsx': [
    '8e5df13134b2a50d364d38b2015ffe2e7b202e4793ebd6d4d19ded04028d806a',
    'a8bb179f3fcdd1902d477e066cb09359cae85847972a2416f853b3b41334e67b',
    'a87917f2ad4370bf25cf7c159b434d5ece4f169c103a08cad956374ae2e8958d',
    '67f001b5db8066b79d9332beaf3e38bb125cea4997d76912888c1c08fe885fa8',
    'd4a411e59457d184f38f66a791620c25b30b660e0e79a8ec1b1468feafd5008d',
    '8743f53b8aa6f1880fd32df189bca5d497b8b915a3ea1411dc13466f79719a96',
    '6efecb55192afd3d238ad568b343d4b9b8bc9bb5e00d3ecaf2a19063137eb4bd',
    'd995c0795b5fbc13403cb06eafc7ba78e8e419b6e9c42fb90c7f9fc540df68ec',
    '991f41a1e80382d9c36c048defea0f90db1c095f158cb7ce72392f512b519950',
    '687d2d8af48f91e6a47513e0491b5b7694e51dd8c106e0cb17fa6c3ea2b8cb85',
    '11c139c000478ac4dc7663a5b9520ca0b6a0dc0d58d91321a52dc50b7fe1ce13',
    '92d4b2c78ef473f61d6b3c198ffbc8881ad7c52956dd82e23799d867077b61aa'
  ],
  'lib/protective-headers.d.mts': [
    '85f5d6ba9ac7e2ff1e01596d4dac2b8713ec360c02790123e2b06c6818f83772',
    '5ae532adf49d885e2f531cbc4cef469669e63e6488146949ea75b9f68ced6eb8',
    'd1a3dacad5e4e443db13105056c48a62cfa3a9c721cc7ac7b4aedfd32bf02fab',
    '60247c83f6e0c446dab16701500d36de920bac83e73fd47f0c2caf024cf2c3e2',
    '676b977fecdbf5afcc4654df3eadbd74178cfaf184c952f37027cf6c5eae52c4',
    'd9f3e32fae6cd1d60b1cb6cb3cb8751946e5c550b1c052ee94be21fd29ebc571',
    'b3990a959acdf9c7486e902402796fd0ae978e0361d4e4aa63ce3b18028c00f9',
    'ee77dc2f651373feead37954e242725b6e7de709919826353bec74cd18e5aa16',
    '61236faf44e8eaed761b8b5975a75b9c5cecce5ed19545631d08b5a1c2118454',
    '9ce222871853e33324347cb8716122b3c0292270a34019eda5dc1275961bc4d8',
    'a92f2e15f1ed49d69ff281fc66f78f087a0d132fc5a32bfeaa53c96f88c6614d',
    '180fc20c505048b8e1c79b1eeede5f05f30b4467a99c15f99a2051cd275bdff1',
    'c86d348585200c9822617c0fa63eac6bfd78fd7dd850734e24f3ddf17eb05f7b',
    '68b91444a2f921d2b9edfc55d59e8e185c5a98054f11fd1d4e477d384f8abfa8',
    '1a4f8928b4f6e04f7e260bf20c03b78488ae7b57b0a08fc7ed1d38ad7cf501c4',
    'dceda8cd220351e1ab95cca997e659571c4e991ba3bd32a8bf824446f723b57a',
    'e39f126aabbc9fd1dc582f0911804978487d338aa9f36c6d8c3ae1e3ba51f4e7',
    'b4c63b1c271a1cb9ebc4757c897c51ad4f3f6c625b534a490d45fb5c3a271d9f',
    '46d013eb62dcfec640a8aff1a420c77d52567a866797415f07c893899f58724d',
    '64be8922445382a76c13cb79876d9c9f54f87045c4b8701452c676ba9a73fc3d',
    'bf6f578110ca71d456e89e22f4ee532baca77b93561ba12d7fbca22c0cac14e5',
    '58beb2ae922c7afcbd95a9c068629dc9e8b45dde71c591e73d16f2947e8d791d'
  ],
  'lib/protective-headers.mjs': [
    '6349b85fdab8bd905674fe9d3b5e40ac8325716c8fac3869ecfa6117acbed65a',
    'ede1986170691cb68f3a135f08820ebf3c8b5a0c77bd29400689cea3c4119021',
    '5b1c5b4e27839dabedc5631ac1d668a81607e06509f319b8071204729c16f6fa',
    '022aeb06c5cf4ec95f1336a711a387d67b97cbfd007eabc7b0cde712d8abf61a',
    '6180409f72a1709aeb8a1a405a5e4b74fa03b2f41541d6ee1c891bc8a625f0b5',
    '9159bb4f5d9b7859f8ebb18294921964013a54805a643ab19f123200939482cb',
    '54e3ef9def2b3017b728b752c6fe83daf3c2640a182c87a88c9c4d0a7cfe03eb',
    'd6eddc96ab340baa8ae579288595cac70cc984148f64de57b9a170d50df1a3ba',
    '23c70e2f1bd7059875b71547502a9924c283ad7e5bb78e6baa11555076374eca',
    '143cde3143cbd59608e0b560a46565698b3b65fe8bf33bd2b737e85cedf359b9',
    '49f88b718113fd075e2fca6818af7ddebbac0d9b2f3549d1a0cdf9e0358d4f7f',
    'd3bf17ffe5cadf543e5045e2846589da949906aecc2e51913eda2550d8392a58',
    '384cc3f9b09c5240b04e82cab33c8aa2d647947551592bc9ab966f4e1b58f51a',
    'd0039fe91bfa03a2b42a3d758813af629d12f70e98b6c71cd1d36cbc3d247f49',
    '6f4bf5e4e4a4e39d8e166e0c86e598b16efcea3bfdf79a81666123718c20ba46',
    'd39cbc96bf70260007b01114c6f4419b592bd01ac961adf1be5634962e72108d',
    '118160edae88af776b70e3854a943750461d493e97bbab4e085e4d13a062d038',
    '1bbc0e059cfbf5f6c7f0a3bbf3b7f70c40f91b19b65fab27529d5c249c36ab66',
    '9437a6d38ff467be907cfcd01889a10dd1b60d4c5ebaf71857ce146da11dfb3c',
    '35b134409ef83c440334ff51b117c6d925aff61ecafda8b5d4ff7d8c3c1c1991',
    '4e083aa739e3b05245aa3c4e8f35c723aa256a8b737ba577032f0b0a2370ac9a',
    'b0fb64a6c6ce9ba158bd88a3d9b82d1437966ca54e753f755b4304be06c8e3a8',
    '1215387ef9234ce3c9b9d332fde0c5cff9dd6edeb1630f3845c82b8236ede0e7'
  ],
  'app/api/intake/[id]/upload/route.ts': [
    'e32d1b8ea0980995fd586b1813035b6e92c043a8c159ca3a42cc1e286071a398',
    '734e6405a942a3d392168fe8de0fe821a2a01e8b23ca70607afa4be162d06b29',
    '959b6d55dcf3f3fe1752a3cd0b70ed4b01ab66b2b19d955b5980c26d30eaa47a',
    '4024cdf0a5dbf8375133234f2e542d59f3f26816d23fe8fbd6361d7b76252e9a',
    '841eddbe7ea9db64e648885d6d1605d94983792f4d995a774f5c8ac6299ac7d4',
    '5b969b1f6320e19c8d14662eda11b295b0c22cdf6a9b014608f5422ea90797cd',
    'a3efe94af9fd263b7e3bdde9323f6bb8a5ac52b7706c22322dabd02fb3bde4c0',
    '5c6c69fb84fabc444f09bb7c8725b0ced39ee8638ddc0a0fe8bddb907e4e21d4',
    '6020f6039b31e242db889f8d5813ad6260415598c5244b119d259525a7b538be',
    '58e7a6176fb503746b2e9b593f8a7150dd797ae4c728e33260274d20e65c3299',
    '286bcfdeff20d5672e6978b2aba13a558452bb413e148b96b951d95291d7c340',
    '5783b842b5f06d849a29d780d1dd97b84c6a1466bbd625100775ff2407d229df',
    'a61f2254e8d6b2d9acd444bf2cc0804b49eaf8936cecd72fc70b9b262be65cac',
    '83e3c7063a4507a5a97f1f50b82663995a3f8bc49200060580e536dc93f2f05d',
    '8945cab044e2cd234ac5756a691c88319c37165f157304d4d1b96e03668326a7',
    '7cf2357c1ad170e3248b7d5f65c6aab4d8672b5a9d883af4835e0e82042f5ba6',
    '93040f96aab8fe1aef78dcc3d598d0eef944dcd0528bdbbb7d63fc14d02dea1f',
    'c748c3c07b09494d40d64bec20532d04961553c1e02b7a5a1fb4754d32b6494c',
    '18e9744787897ffa9d8dde78fa6410eea5ae5f3cfeef00546baea8304341d8a3',
    'e4efd411f16aefb7d8e90636d90eef9ceb5d5b8884d7a5b8239063ce8339414e',
    '8d06b84448f5cb79d8de2894cf465df40835b1c6d5f31ca77bc0cd65f4aeadcb',
    '4cc7e2978820db1ce6763aef070ea99fc38702b9b30e5d64f6a71d0584f16ec7',
    '3c0bc187921a637474a11e684ce1d7e9e94becbf3249b45ff3e5238a31c7f819',
    '6a1754cc6b224d735727a6f8501d2cb562d806cfa4783b5adb40cd7ae7ca2fee',
    '61b8aab8422863d736384bad6874380daeca354803a3ef59d03f4c9c1e34f04c',
    'ed7838e9207a8368d875d2c9d80d2ad9a022efae213b418eb70682ba6a0bb127'
  ],
  'lib/confirmation.ts': [
    'da00eb42a8405e80a92307eb87ad6601259325e54219723db817aa1212aba11f',
    '96eae234cbc1c6a1291dbc98d683600b3e32abd174fa6fcc3208772128b8e018',
    '4c7048335a65ae1ee9b9cfc9bb9101e73e42585e2782e8e8232ed425cbbc0b48',
    '8dd24ff2f26d257b24b076b4ff79e673bc0d09831370999409be779963cf9e1d',
    '2c244f44abda1f5ff0112a3f32c0c67548bf7677785688bf24edf5ff4e85c3a1',
    '2a07b1a4b80ba670f4565d984dff9fe40c3ad5b2ed8add16e36702365e27a943',
    '1a5777ca7f447b06ee912f08322b98a5a41c340f9ffbba006421da6e2ab743dd',
    'bbd7edab5c6ffef9827915e8c8f10f6e7e149d32bca55ad7568723f64b780338',
    '4ccf4281cd3c6d7ab7001946ce2d2749c6bcbee0ccf59bdf3c6f693316fbb947',
    'ec5f46fecf98d3bd9b60eb4d6e3c013584d53a0ec012171d5b7b3986b19dd6fa',
    '2048f9d8f6a421a8ce6c23edfa917f3d294872b3e68178d0c93063da27ea8f71',
    '866fbac1df86aa587f3ef80a7b29181a905e07960de551ae4e673e99f46b09cc',
    '402ba5768c4f0764ea5452bdff729c7e5c3637316ee736c687f77f2db32a35b9',
    '9cfeb3526e2480f9f8fbe86defb4738992f1057dc7547e55f53b1c8be85bf033',
    'f8a0b435c678543cce7320170d886b63789248d12c763ff8631b5d860ef4e88b',
    '2810194c75baa74f9f969ae5725e5e86408f37a1bd3f1fd8b84d86543b2cd471',
    '9e142dc4f278a217bec886cb3b34d8ba476730bf0921a9a5456deb5d8a4c6fd3',
    '66393fb4426e569433c80c3cfff8c63f7703102c8b0aca53eb664309b58d2004',
    '992f69fb0892b945bd4a6a7f1aa1257fa866369df17154c4a31815f101ef0b12',
    '21b65b9bf2df821ca24632001c2151a0ad584a09d809c092b5d0c8fd76661f6c',
    '27b176c3ce3ef1bf8de23113b12b23ab60671e2127832dde39415c507ae9b2f3'
  ],
  'lib/preview-gate.mjs': [
    '8d1fb3f5b099941b7b3afe5ad4ea73c0aab931857ecba749d1a3c82bafc69433',
    'd23694808275512c8b1e3446512b6efbb12d9c00c269ee62d35fef21c58fd9ae',
    '666262610a2791d78cc5dccd9ebdbb2a0bb11821a79e0feb135f579df0c13052',
    '7ed24054355d3dc47ee086275f68c368b1b0fb5fee64054698aae2674f544f4e',
    '11e7c783fb70ec186467318b0b8e2eaf57f3b556bcb408a675e111328ed489d2',
    '95a65039daddca50f2c62511a8f33371a14478260a493751d6ff627628a9d983',
    '834e19a11046d9b025b837667e4ad6b18bd6da90cbb6a1f77914849bb5714bcd',
    '3c6d81a82425610e0d003197213a37740a5145fb63254d777632be271a9d4318',
    '2421fbb9c64ea7976eb8e7904560b2fa739d4923e22a1a2fa6e29dcaf480c32b',
    'e579b63841b13700786793a308f3163f7524c5c237e2f3d9d86f4593f9101af3',
    '38eb3a218296181857a619ebed42b4166df109d8cc14f527d78c00104c3a2551',
    'cfdee0aa22c0b7a656105cb0ccc83fb75a45cc04e09a3ddbdb2bbc173cc01357',
    '80a666637bf3aff382f8afdcae6c87f48e5e84a3e3b6c6a188b06cd36c28c8db',
    '7ea398dcfe3477aaee464ec376e3b2d2b2b864658d88f327e6594d7cc34adbe5',
    '2fdd2ffa525d761f80fe093a49792668b573a077d8a0c01e21c5a583125494b1',
    '54e074aa448847a24ff0e0b19cb5c37ef30913600c724c53ccc7cdffe2af4da8',
    '0c167916a6187f4731c7d4c32ac57a38b262f1f91ddfb7f1efc0c9488fc3e1f7',
    'efb015eb303364c5b7913141887c2bd52483fc5b3edb25d5fcd4407e7956678f',
    '89e194df225159a1166be50603bcc67cc3fb47acde8a1b13fc5e3c2a0a6c8704',
    'e634be619400f42c108f631a19b9eeb60d05e4b00add9b823213f1150e2fdcdd',
    '4b0f0f728dbccbf59cedac096c3e5988e0cfceccaef8369f0754a4eb93c166ba'
  ],
  'preview-server.mjs': [
    '708fc1dd9e35666369b38ebe788c8d0af09941a42981fc7fa556ad137553d669',
    '618828b319978627ee7d2d58aa1c91d151e243b01b0326c65cc138f9ae146c69',
    '300b85453fbcaad51bbff4ed97086849cf6efba8b46a00184fa09e2fe9d0d266',
    'de49638bd6828960d85a2228963b437e96f8dd97bce0406c6b8975bea0b7a0a7',
    '338ae6d5db72e5ea17f8b24b0c5613b91b1fa5b9b82d276b8c32eecf136a54d1',
    '51ab2f5eeaad4249073104718ea8a7e77d33e342205ce4a9414c02e89c2db59a',
    '8dff38784fa133b0a4613b3e8ce5bb473f90bf636b8d078cd8006042417d0aa3',
    'cd697c419649d980bb2dd33727eb02157660c8e2200027b3039032d80d924fb1',
    'fe43fc1cf3a3de613d57b1708c533d90be4ebdaea79ac993658da4f7004442b1',
    '70001cd03f176d8324fca4f686af6ebb421e1bb6a630535486d92cd3be64d99b',
    '35bcafca1437f8624492ae504ae5bc75432eae1f1c96be4445ab12492f65a14c',
    '3425592a902fc1ae3e576dcfdd9cebcb710e4258e367ad03fd56f7fbfdbef25b',
    'a3bf6341bd89358b740657e4015cbdc25ef2c04ae28626ddb39c5db1372ff892',
    '18142558d028b41d54b68a6d8687ff416802e8bb1114f4222b5e2e8204583aac',
    '56fa7886b65cc10668379281d7b5de645260caefea43ccbdb41e17d13e8bcb1b',
    'd0ec08487aa8a447c71e2955daaa83924c69292cef3cf599268d3a2e92b9dc16',
    'b215da5e0642e70423227826cb2af944605fc419404260f57535b077e6ffef6f',
    '2e5c66c774eeed3e1274920be222eddf9fb0120156c9fe9013439121e58a32e1',
    'a20abfe609933036ba6095690f3f40bcee1c24423a961de7acda71cef8ba52e7',
    '8c4e8ad3515fcc78af49e42723ebff9c219e76014cc8c58ef9e8ed1c698950da',
    'cf2256a48ab53bdb35a1b6fae2366bda521661473a32ca129feeecbc625e1002'
  ],
  'next.config.ts': [
    'f042d300d22ca9ad43543d0463030e39c3ff7ebcae08e0501d7ec0440f653aad',
    '7c00bce62d4ea59174a3f83468416050049a7d7a5b529e14676f228874a7be8d',
    '96294e8b8cde09bfcf79d759193eeb24cdb8a672509daee30d2c9282934e523f',
    'd3f7e3e46c52cd536623a1475a07903da7f61aab2d979406c484766abc5d2c85',
    '345e203bdfe7b7a40a4cc266f12da9e9b4393859ea2b23152a8d8a6c9fee2f6b',
    'cc279ab57ad7677ce9f3fa4455bded2a750930249b6bbc7bc8f6997d912e3a8c',
    '30c20e1e3b7920eec5b231abf9f46aa0c56b6f0aad833573d7aa9711e2700109',
    '3d5a6ad4ff1b01c5eb6cb782bf6f7547dd8edcdc0bf9bffd88a985dde0c6367f',
    '18f1d5bae88c36d93f81bad126bd63dd2c2eca1be5e1975937e91ce50d6e27c9',
    '5a563b6db79004f6d438d52741345828cb63fcdb5abf35a1a5f7adec5e45f6de',
    'a51dbfa2bc51dc6dea6b309c74a79d745b4ad0f03be0c8f2073a1a4e57a401c3',
    '87a74910b7e4d2a0d458497fc9641ec03f3c84603ccd4d997c9967938827cc94',
    'ee1660ed552af1ea7c6d4f3a137f45dc3aa751dddaffe81b2f91ad38c6f47499',
    'e43d9f4d5c808c8aca7c7a2b58b19fb14efbc938d9ee6d31a978a2e9afb211e4',
    '6ca50670203bc6180c4c4ac04bc5ff40ef59f86d7be09164be0a36f2bc91f671',
    '143f12c12f0c813baefc6f3590efaa5a0a335cd340ed76e99d4228250f5e57e6',
    '17e5b6b88aad752c390c3809f855610ba733403ccded4ed7c5f0b87c9667b610',
    'cff6190b564a63a75a0d56e1802f4bb5be9c41dbd982c31c540991dd2da85156',
    '9596a2a7d09262aeae281926c9a1f55c6dd66349b29a41839264f0d8137fe779',
    '61985ab9871d1c2e1f90f5300dc103bb564ac7025fe77965f860bb0deb5f769e',
    '1f87f8533825c2b030f390e22b523780464d9a2e474e52518ccd120371fd1625',
    'ab9e10c68ec5722033b49605c3a5c8c5356da99609d7cadeb92bc48c268e5302',
    '295b8bfa18003dbfba00d9a1a293cbafaa7fe7db1323d68b993ea60ba7b74738'
  ],
  'app/api/health/route.ts': [
    'e24236649f3a4f3b005e8d65f72ac7f54f13798967a04018e060baff26b4ff0a',
    'c39fdf1b8e1ae19c1306b22ad15db8c2657d83c98a06f823b2b9ac086118a430',
    '694b2e246da4f502e0edc78bdf5e0dfe2d069412b3bfdfc6c23cce618969b580',
    '91981ab42fa98c974667b243e0d20b94df392a710069e95c5faafa9c12ac2049',
    'b420339a2f3b5c9ffccf2913656c87d31601c5c3fc9a370e609f4433df2cafbb',
    '1a93ff5579f3a16dc67d28daf3652365b3cbf311ba30ff128cbf688604c49467',
    '1d543d623a4c30c9fdccb3ab8155c79f16a31139e7eff91c748195dc86af835e',
    'af3ff90633a04d13c1f27d3a15506985f644523bdd050aca1a90187e99b34ff1',
    '6570027638f24a1ce81731adcb81cfff01d898666dba7fda6aa287c1de9bd0ea',
    '94be718c52145b364478251717fa8c81a1ef495a4adc04029b7343cd57a7b4a9',
    '01e67fcb88dddc24875ae89b54c0f3006a9beee80e646df145805ce346db404b',
    '0225343c3de4a797863a907141188a9048d0e20bf27c64a43641471252ac251b',
    '655b19a67d242ac2cc496c6c78d54cd8116f2d02a5bf7456cbc72e853cd6bab3',
    '44bb8d9f390a76ae1470a17914373df822879a71fef87b226699ca14cd523e47',
    '9e402c528b11f605e825a8f706d91b58f131bd100f432261e5f7756c18ae10fa',
    'b860a14f579580a9ab2e5a485e4642021185fd1e2f892f5eb151797d81125540',
    'eeba62c5f83e87b6098e8ddb276d60340ea79bf429ea555feb8dabc33216e4e0',
    '91ca587ce00176e1003d990fa2f95eaac923d2ab19cef4f861f306ad8af9b141',
    '792e252c90890eb7d8ff03aafc0733702e046370e15367969e357e826d7f7003',
    'be5f305eba59023611544af9952ce85bdffbe225db36c5e4e62228a50b9c88c7',
    'a587971cb264dccbe00e1f71ca7b3c4fe7543f4bfa8bfc2c98d97daabaebcdfb',
    '9033ff8e4cc131cc0a4a381f070880b5e42e4206fa271e5105093c3cf1b828c2',
    '3a074fd5bedd5cfebc9722ffcf6e73477f04c63729813c6174d76525bc4ac942'
  ],
  'lib/hosted-intake-ledger.ts': [
    'dfa72bea4d079170bb310c0f3e11f51c66fe345a153ecaf1eb2bc6efc1fa2d6b',
    'a702e88f29be0809ff45c059807250a8bf034d8a2e78cb688a183cb782e94bfc',
    'b0b02738dc5d29cd899896f4677d35887bd3884f866ad4f76827d5cd7ffa647d',
    'cfbfd00dbf8b173a9a9c36b0766716e286196804fd5e3c579c350c66b44586b6',
    'b8b896590ac883d6fdfe8979df9c391a04230a232d489848a687fb3103838162',
    '702ba712ba0e6ce86f0c544a44674015b909ba0d243f751d650cca6a5315a9ed',
    '33ed6f83303f7558c99aaf9cbe920eb7cd1ec5e346bdc376dee377d1670332dc',
    '9350f3fcb96fd73509d5f686a71f0c47e755b470c8081d21cc7729997bd104e4',
    'aeceb62783fab5b4c6526efd3a10e573854a8462d992d1ff3e1a0ad7bb28793c',
    '69ffb72ccd0e58222195c41e697a35369c4e09bd10e7feaed4ac5bada756e4f2',
    '95fb0fd1f8be0ad19b49ff1cf111b0f4482f4fe55f2940d95a9a0c646c3a2706',
    'e0e39c045fc31b3012e3f970daf1caac239c62899331e337481d794948ff1d08',
    'ef6082dd683b0134918dcc7e82695d529e22427f9d14d90ad0ba67cfb9559a31',
    '0d01f9164bc6b4b95546850c4f5cc64184409531fe6a988e52551b02ceaebfe6',
    '68424e139fab71cf0682411d02dbdac61cbe2c3392f0fa22ff73a86ceaa2b695'
  ],
  'lib/intake-submission.ts': [
    'ef1699e543d9ec486acf96f2490ac3765badb42ebd5ffdaa4eed404588650f7e',
    'c15a0b2fedade7d9f6e17fe48d42d271d71154259d7eb634c946011b2ef902b8',
    '457df5e15d81db66348a40b025b7c21af064ec82c729273640e9fbcb099132c1',
    '68b60d43ed897ea3381edec1a5794a965384ee61d0a9386e4da5a75531212888',
    'b466c6b5daec909125b21ce4b4c49f1451327f1c680734d45ff8fdb4454e65e2',
    '7f7bfaa77804548a6404780e26ced01275b094ef437ef264c287f035bbb630cd',
    '595637de00573518c57cb73aa932776d4636e22dcb528827ac5855e7c946ff67',
    '053524690b4ecfb48a0a219d5ee045d8267b95a95d7832e4b7899507a5538853',
    '511c1377489e2976dc000977408c6ff51cfa30afd5046c0eba89db89f09e6e16',
    'ad72a2c72b690132b27b9412af20fbe7e9c362571e4ffc6cda43d9a2925c5bcf',
    '628baf98fda27dfa9d20bae73e26d327a9bf9f70426d8974143fe03ea40c396f',
    'de55e519f3d2ae0adbc3132a588010e8edabc2441848ac57640d895f08624298',
    '94a67e49401155f4d0aab122072d022851b117340ccf77b6085725d8e8e695c1',
    'fb3604c285bfe05056dc598321c8335f7c37e17b1eada81275a2117283801793',
    '60b097c7136442fdd19cfdb20bee95920606c1572777d2992798ea30961b38f5',
    'e1e965569cc88137a5748f60bf29745e2fea02d701d9c5df179ff81df0a5a85a',
    'a5e25503fb7275643e7bb61aed764ff66344a692f4482eb4e7c2047ef8fcadda',
    'e3a66e6962b20d2414a957fad091a5eb1070c553252faa4d99ca9c153495af8b',
    '2f666cb31adce560d189296d5e53c187e87357a2c4c45d33af13142d3210d3c7',
    'e301a6ae5f60dfd8e26bdb94b5a98471720bc6808e76cb673760676d0b6cc704',
    'abbe1696504d5e31aceb4a7ad63d20af3ca5ef8abf70b41c266ddf926b0ef180',
    '0c516457287b512ddbaa0685826eb0593372192c4668e4f519d36233f2e72001',
    '018bb4d932cf39b2150340fd8408af9bf74735bb9eb69a0aa858abae6a2213f8',
    '8978dc39373f55e8db04873b1a7395187ff7674dfad72ebca7aa9924332ccb65',
    '17ce157ccb2fcc23ccd6471629bfdcd6bd03cbd15ab3812aded7eaccd0a4a0b0'
  ],
  'app/api/intake/[id]/route.ts': [
    '2002464d93acf0cc442d304fc07ea1a8f43f03456a02a80822422b27aae82a64',
    '09a499ec048953ef68beaab3d58bfd332c20d72c5ce639f73353cf1cff6d4e04',
    '7158a36fef8346588bd75d3939993db274c0e3b8c75052a3381cee03e9f4d0de',
    '676b2edf4145858c56130dfa3181f5f715ed17fcfd7b7ba2515a3711306a974b',
    'a65f792dce4dd85ad57cb0f4f283c477396e96cf9d144a4466230b7f2d4e5fa6',
    '8d9de14700c1344b3a56cd030da1d5f478d3b6bcce41713ff0fda45acd1a63c1',
    '3d63f1fbdd13cffc489792217c7e5b88c0e64ad9565a76cb50c58df8cc545a20',
    'ef7cb57491bab5d2e8fe1bad2aa26975b66e459d4467e6ca042e9b64f4370361',
    '787e0ff40c882eaf9c005e68198f061c8220349c56cd3b872880c8acd12aa5a5',
    '0c00597c1188a2d9175805b2caa848d3d0c342759107c6d9094745b1754d1cb2',
    'e7bc54c5d84c1323c50c9a47eb81090449ee52fbf9e325b1eab73798a8bb2225',
    '037bb21052852e4cddc8fd3f6c9e0551aa15b64fe61e2b9f8aaa8bc637147ae0',
    '0f50508fbd4ea6aac16a43666b8429d7a65199cdbc763f270a8f4b0e90ca0fd6',
    'c74cfebec524520cfd384f2ce17977fd6140a9eaca2e6fb3d8aba5a7165cd9c9',
    'bb206ba2881c3d7998d5f9826da155efb0b0244b49ed3e8a4cc705fa392b0267',
    '588b9d73eac0f9510e715623609da91c047676a96fdad7fe8e95c704869f945d',
    '37dd2ba95ee0b5af6a5b0e00702d41bd38148f4d8d39b426f2c34c948be5a68a',
    '7f1ff2fa6b04ea0f3515fa8516749648bdc5988c00bb8cb25289550c0d9a81e8',
    '918186c052e7254e8a9174cb0073a72e911fe7e4bcacd544e3f986d74a9d5945',
    'fe4a8c763aa000be4de9bf88ff7db0b6394b913a3dd0d71f59325698231a6174',
    '18f32110a6181476444018d1fde0434e88f218aa64ed67da187c64ebe1f7396d',
    'a3b257181ef44e8400fe6b6e08f2fbc77b717bb7e8cae3bef64e043986cbdcae',
    '8a10604c5c8ee451bf6e4d8f473f8f8d753b583a81d5c3f8a89627e5ec76054f',
    '8e301cacd4843843ebffdaeb406080d6a53157a590590f6925ae2cf142e3c6fd',
    'a265f28fe86a9983de424bed3d0f47141e122721745336957e1fcb6b5cdb51f8',
    'df8a978f5f6a07d47dfc1aaa89863757cc9523509f927dc5d3e69db47f4095c8',
    '39f6997e618366c39244880d0605098dd3a67480fce3c036f50c4a92610fb437',
    '99f84e4daff8dcbc18013039d0af93ddac3f5722754e4edfc7a741dbc5c9732e',
    '18cbdff4c8cff9b5a64caea1c7161ea9e0d523c8509d582db27b6e0002d4abed',
    'bf1add1008de2fa9e7347d23f186de87cb4f98e7fab09ac63be53987a454478f',
    '0bccd9f29361547b8fe6b3fccb369a860b74d17060a1a8e629f1be469f1dd011',
    'f07aebf0e369233129b260cc86ec3b9164c0d341058bdc37b3210d23403039a9'
  ],
  'app/api/intake/[id]/validate-page/route.ts': [
    '4df58b9fe18b6042cd94752adaae1ac62b483fdbcbb6573690b8024a6e2e5851',
    '38a96c1be4bd4d4d503c7cfea2fbfc3c963c6fe8fd2cd5fcf8e79c44fdb52c0e',
    '768304a9168b5f8ab90ca66f052551ef962746250d2f923f1b831eec5cac9f6d',
    '02bcc4ad722fb711cc59cc36a90a2cdc8cbc319e3e88847b42a7b1bbf1d9ce47',
    '188924375c41231506c59a25035cf4d692c3a1dc9eeafefa7f72f3a44a0057b8',
    'fad116b6b3b6feff5031ff3485136ec751d8fc780b80df2692fbab7731f764ed'
  ],
  'lib/staff-grid.ts': [
    '970627db3f6b450d2fd9c5aee71909abaf1c646dd0a69c4442c30bd58a0f8b86',
    '417a7e597e5f83077b09bac9511cdb783a2a93e9c3fddc4fb83486c7ec3c18ae',
    'b7069ecaede5eaa39ae047aee45ef437439ea46741f674e2fbed38740f4e826c',
    '79ca12d56eac1ac9d9e6b71a45412be316bb7dd3f7ab54ef27bb01fe4f526073',
    'e05be2b2ea660e43204c461259cc66bd8e21b79006076dbf0d16ca19c0783751',
    '237a0fa37138c29332395a6607ff7679b054566a1cf74c6240e12c398689ccb5',
    'b8abf71a0ed5dd955d9c13979350dc24c001d9c891c7cf1f007dc37d51bc13a4',
    '89ebc14e584e399b1c4dc6faa9cccee3a6803f4efafed17b53858656a17bf853',
    'bc730c97c733b0ba58447fb12fb44c6729181d4cd7bacfbaf1945a4d390ace78',
    'd304162f460131d50c8ef578d2298cd7bf4e8d6cfd342cb83bdae80f04916c32',
    '9ba623a9c30e5651a1478ade52a8fe08bc82e86a0fad28ac0b82cdeca3e9e579',
    'b9d46d30914bd63738d181426b4987565dc71ff371bac48e14642770401f2092',
    '57ad01bc528bd3759169fc37f63b3262f794b1df2e054de89d74bd859f70e0fa',
    '3cd94aaee283a71e5310f8a4040d0ef8a49de59f5421c1a134eafa724c3bfff2',
    '69d5656168450edd3c425a289d7fa350b294daefcbce37467d054a008f0d2dc4',
    '26dbbd8f0a86489322bea007c428fdf02f687e5c1fa48e8b3eadaf63b8187d94'
  ],
  'lib/staff-session.ts': [
    '2f0a1651fbec30d769d6860d5fbfb239d2af7dab1503eb64a59335bc2e229c11',
    'ddfb231dfce81b0b3390eeadb288c0e320dbeb7fd9dc7bd16e8bdbd0f6ced1b8',
    'f98e94aa86ab6b17016be505eacdb4d81878c61541fe3f2e0d42b26ae5c39b19',
    'abb3ac00d8448f3fbbd309ca4d2893a5cc53c8fe379abd4510c1c0782aa3ca1a',
    '0f3fe6607497c15f9fa8db25317c006c8408e7fc323f3da4155cd428d92b0ce3',
    '121fa25408e3ac9f61720333284b19c3ff3af3bf90a6e4bd91ac8b805d78ae42',
    'bf8d3600b1cd2944feeb7e692c388debbf12fc526cbb7a30037e177291b9d2d6',
    '534c4a12c99feba1927416843f421fc439c7032ae249206085215e2af5508e62',
    '06351b5e2a976d5fa6151fd18d606f5287fc8060fe60f3aa596e12807672f82c',
    '87f78e492944ea6997c58eb3adbb8fd8a512fe4b17b79ef1328b98106b628342',
    'a299db9a171432053ca55ebb6e64b947947721559cb09c1f3dec6cc68bd52a1e',
    'ceddd177d2f79df7f191394641dd30b05fcced24d4e594b2f14bff5b095ec5d3',
    '62dafc5cb7d7690ef774146944f78a307331d4be6be12edab59926ab1082c76d',
    'f9fb495bb7863ab9f3dc7ef162c3641bf7f42bb5ec081e04adda13b4d4231887',
    '16180fe98548028f2a02919a0de1b9029b7dca5376bdbf254ecd314abf24eb95',
    '8f2a0477661e714579ef7307b03a70bdc9d173b615f892736fc0504fe261ad81',
    '4b00a7ef34b272c9da4d2b7052904f01ee740ce3a4f4ce53ba1dbee5963e54c2',
    'db78418e7c848b88796109daf794bfeb7187783bcaa01088db373356defbc470',
    'bd59d38ee85f34eaf3078fc0607322620343d0a5448a33c21b717d447210c10d',
    'fdebecce433ec858dbff58d9e36e265410afcf03bf3b0e374eb7e28a1fc3bd09',
    'ed4b991ffc3818d7d77e5c83cfdcacbe8fe3bd4e3906f36cbca748f6914fc9bf',
    '78fe0c22ca8e4ec4abe70d811c81214956d6bc789be95d74610d7c8fdf8c8bc3',
    'ec08137cc9be4ee42c55602409a1db561c7e9c3e4079d3d25ffa2f9e31d46529',
    'a18f77bf740c6dd58f1f2c9c2663c3fe3592e14a11dfbb135cc23f51dbe38907',
    '991fd044ce3f0575c3e1c15f26c0d6cd76fdbdb000d0a820786b654d29f6e415',
    '97b9f2107345f088ecfeaf200349a42e7c64987ec5791c4e45896f20ffa13b74',
    '8e8749a24e7fc04fe43fa71ae14e31bcdcc879b81292c101adad60e466177385',
    '50b67ec630728060a33e751bb053548336617dff1c5e57d528ce5a4458556df0',
    '6804f18c4748c1a5fe8e7783436059672ed899210626d266d2c93295f3fbe083',
    '99a4679538b5b52f6141f10b6356966168071b6f1ce279e91b6ceaff6745d9fd',
    '0ba1b794c3802f54af646e9f9c273b6e9995435e397ad8d826b7f8a79c4760ab',
    'cecf4663ec4b44e11c9df9818afc4743a5d378d44df660b90b23bf44cc1a2d2d',
    '049fa6cacb5d8ca9f09699871a617a8b3e53eaa7624fe7e9fc67a1f96d71dc30',
    '85c4e8f0d7cb03e65adba037539551a8eb93823b4b090328769625de3ddfa548',
    '74009fd4214153d89d48afeff8f95726ac4b5751aa195cde38c251ba78987a61',
    'c70c4a67d5fd481ce987d08a4d4605c8b0c7dc5eb932a210799bf9becddfc250',
    '4aaa57476bbb1935c78768081d5114208c405ff8d7cf6d886ef6590de909d800',
    '01042a8a97e439864f000435b2c416f1ba42527b1a458d2c3cdd9f30cbb4b1ca',
    '63fb1e4b399f2d6eb2e3ecc7c83b6132cd39b4e93ee09525a65fccef79e36a50',
    '6aca8643c02435fbe4c168f414f86de18b5d5be1dfcfe77e901fee914b299527',
    '97f5d392f31e1108d14fcf3f00f03fd377a2a55ff27f11218455bfdb0b9e0533',
    '1b0fac2e39bc232b41ba78dba58bb67f20368775053fc56a9da8486393514d1c',
    'c7dcd8afebc885b3ced1005a1d1f1eadc33357abcc0c11bd273eb998660722c0',
    '9c9d8c02ae1ca445c0f7f5feb662a2768128a54bad42ab39ff9bfa08f31bd852',
    '0ccd52e8f698249b6b08ab18c2f5339332e617496edd9f1dbeccde2d2599aa94'
  ],
  'lib/filemaker-staff-adapter.ts': [
    '285e5fd424756f743d230008fafdd8a46aba718b378ef32cb70fb134b6332cb6',
    '52ce1b6de8c8609bad10b905ac630377ea07e20591ebbe61c4eee9e2af0953c4',
    'da20d70b502901e9d1c6989c95abe4ad001e123cf62e66459f69060171e4df0d',
    '27128ea72f5a8eaf40b7413e72838e7a7e4847f344db5e49c890367eb51a2f41',
    'b37a6091e2236c555283c4b6853417a051a672b21b2f89b42c642058cd9b7f49',
    '69c931b57f83320dcd160b72bad2485337ccd3166f84e198f694379e2be67746',
    '50955f10e88db50f675982ad8d6bf4fbee0735f69cfeb35f7271edc434c7c8e4',
    '8ce2da19ad9f334c219494b3b63c356b42f6027d58f86c4846a782f36d66c6ad',
    'abe176c4cb7b223f62be29789e5dca355c300da64aa74283f9801d25e15d9146',
    'c5b9766b68addb4fffbf2c115f6141c58ca86f75f8320a3ff50d5d5fa3dc4733',
    '2ecefed8f7f7b94381c961810380f584ca722d8e33f8fbabd5b53cf2131573e4',
    '0e114f86d44d908ff1ea58c0bd931b91f9837fd7976774a786edf73229a09680',
    '1b34e10a39fcc11785e863a34b470bae10dec27b21952b7503499d71d69f2125',
    'b587f4100da091132b1d0e1faa9be6e78a8b2f215e60b36fd7fe098519285f7b',
    'f8031c0749ae16406e7ee69bf5f2014c00923363aa0518158107731fe8d729b5',
    '887141fae6244418fb32903054a66c108347a185ae846b0004a73ccd5262c01d',
    '0169bef07d84a3b11e8286a0feaeb58987b588979508e5616ec534684ba9bef5',
    'a27920fe70e4c349e9331865e2c230fb943d304439668e78befc8f1cafa10c89',
    '04770bfee0a90ee27db0bce019b37acad7894e4359ec8455bd483b8a82650388',
    '82ede644296a7a4271a28fc5dfac989e597c686fbda8b61ae8715e0fc26a8cb7',
    '8da455d0ccf01ff3c9542aa3dfa9661f9370968539a51640d94d7f89a43a4f81',
    '6ba2f03ee9aee2db79722295785bb7b262626c29c0840b57ef17642b4cfad0aa',
    '7de656aafdd416a2f066a45c1d9b8e73d89f00b23b803da0144a32e842081c16',
    'e36f03068607107bf4c49f01fd2a463923b21ff8d4630f3729534a8d9e0e09d0',
    'dffc8ae15581ac4edfc6ee0233cdd18e752a581870dc37e6b3791eae5eaf138a',
    'bfe94211ffa6a89e2ff8f96b8aa35197f5c92cf2d9693bfdd5a6644479949819',
    '06f021b39f01ce344d205ff7ba91527f81d2a5efbddc1f4720b6353de2d16b23',
    '02a4a6b453332561cec0c3d8eed87f54b17763fca27118b2337de6c2e053eba6',
    '36bce4a0b5463bfc8122fe106b4dcef1f114a60a25f21d35f12b187da60cc6e9',
    '962da3b1c0087098aa64f4e5da69de8c1c2b96ed2ecaa7e7af96ba4dbbfebc02',
    '1136930d302a4647713009a834367df4a6887fda26826a5d0f0a2c96bce76d66',
    '7931f505f69c896853bd39b0e991b7b3dbd0e11c5252be96243d45e73d0f6458',
    'f6a681968358f0a5fe5d3eeb0f6422882d9b0affc3d1d586dca0f79ff2954575',
    'af2698d22e24b0c7daf0acd83d4248bc8c7b81f430c729095365f5343830511d',
    '0f755763c48e1fa2b2d917caefb821a3d91b486c9d42f33477d67fc97e8f69b8',
    '5e3d7aa6f91a953d401423a2b98a890e0ba590d2fed395d04fe966713ca162be',
    '0417b3b86efc65eba13e4bc0ca6fcce59525431e38fba8bd9f50c761a7a9b66c',
    '981a75380d5e78fa2aff6357c064e18e50eeafecaff796d619c3df0b381fc4b7',
    'd91f99b31d8278f969aacadaddf98b4163f6c6d073ee31dc0de13e0572aff359',
    'b278e69d7cbeffc768ff220f2fc0d8b0b6aeed0d17769376a9a470caca118d65',
    'c52e9933282cca1f4de14d3913c584704bcd96cb8260578da94c5d9b3c07dfb2',
    'da30f09bae10736132800a44de822dd52a627b9f5523249b8c399635537881c4',
    'b8ac7eacf0f2e3c4f38e3879c9f1f628a6190d6bdf50a47a3447e4a0ad62faab',
    '05668873d34cd6ebd94c539f2d2233ab4652103d3b337b7897dc639709d7c7d1'
  ],
  'lib/filemaker-deploy.ts': [
    '3fb8c604bfa527299fa598ea03350f1c24f607c31fad013dd620b4658a38af39',
    '0f4c449c9cbfbc3b618cb8fbae131618f0d9f85390fd35f995a7083d9de736e6',
    '726f6e92df95ff2d50520b9c40e2bcb0cda97b61883337f346a4c16d9f74a63e',
    '98eeec84ad63a45fd47c75f42fb2d0b1872f03e9a7eb232041bf91f33b55a8fd',
    '7e07623bd302cc52e51c61883563f3a3f7a4506791b832fb4c16a690c5c7b795',
    '95febc2f32493afd25dcd3bb281fcff2bc114209327a6bcb6a77a828cdaaff62',
    'c8dec54da32e222f6a1bbb49093ce8b1c3725769fd77b01d85c79d304276986b',
    '1ab070941c8b5a230b39ab6f13480af74aa4fc5d4bc599e0df3fb1f40f6d8edc',
    '3da56bcf0ee763bb215d3993dc3e667824baea540541c1f9d471658db7cf5ad4',
    'b8369a7441f04339a38b256c73e1eb0528da4346af3d4cad7ebc430d9aac55eb',
    '741102b6d1b89c1d01c703d3b700f5d1066d034f0f652b6488e5af526acc30b1',
    '8665c53559e542452fcc5579568530b48c6a15c3133a5aabe415e5dea91a7cbc',
    '9300251325f1cff0f2855239d9fd30bd4ad9c26758da16c65fe01d87e1282300',
    'f22ee76d334fc0b286b419148b747bb7cc5634e08ff5734ed08f5ef4738cc6cf',
    'ad71968c54e7e61092a6da73f9e669b52c624a06a93e5b8659067a24759dbf7a',
    '059e9823cfc3bb2760779c28acbf31c661ed215264d5f8ca239ac5c5ab080348',
    '6736f3c10763e4312b7c08940a99abf4dfef9abad32ffcc9743a50ce9cb49ddf',
    '34b14f4a70d87b370a30294ef6d3ea510c739f5a1f5232776d52f70d31ff8cec',
    'c3474bdc403f274f1faf71da50f6ff45507fe7a192290140ad0c854c83812204',
    '45351dc1f5b9c71fcd4b15e261e70c4da5b27e8b4fcfec4a86df05d19455172b',
    'dfa5399fe51ea672db6333d981bb1949995362d3427f1bf3b6dcbcf62375181e',
    'da92086ccd8ed14390647e190e79106d5b072adb2deffd229148b1949ba936c0',
    '393d6a8d278b2805838f64c2baa0aef8541cafb2d435a569e982427d459e3395',
    '610fb2facc110c075dcceb2fcb5ed0914504b23530672de3951043bbf5064b3f',
    '18604dc01e11e862ce34ed62377229eff5e2fadff02a16bc06d435020ffee8fc',
    '3d0f9e8e241bab790a5e8ba31c69666c05d2b773819f247be96c72aaa795c67b',
    '9c641027eda73d1de6468a2f8860bfa7b5957f4919b2e03fd93e5446fa24db7c',
    'd9b7a590d89a97a3038ee98f2adade9b6353c182973538d345ff14bbc4b17dd9',
    '1e3efc0084be5c798b7e961bd040aa380decffe135a50f0755829f0bb875ce4b',
    '44e16a224f041b9e7b5505a7ff7dfef7913d538b85806e90d5cf63e1f6e295c2',
    'e8e94a6267276b451b47f718257681ae1029c0ab217d8a0b2abbb3361eb67125',
    '915b779d61867a964a49e2f7b30a34e25e3982998e8632278d4cc2beb8d4a59e',
    '67443621fb4365f69ff364a964280b2df4d48ae88aff50174849ef2b0b318506',
    '0c47465e524002866cafa9662a6f91bfbbad642bb9a0dde2cbaadab7a51a0978',
    '689eda7ce9cb7d368705a83a6dc54ad9ac12cfc14b408d5d805f642dc434a881',
    '0c47911e10194a5784ad535b9c725906a1087bfc0d7a8325353086565408c55a',
    '218ee3491d788222f86d9e2b93796657e2a781852c4a6122901a87fe42593a39',
    '1af0fb1631a1e7bd23079922e95f06f0af3ba25a78e3eb0f5b6ebbc33229fed3',
    'a4da7ad2943c4f8d2ef0d8d8bc5f9fc16768185c2672cae2b22119e839572c00',
    '32b6ec176802c56092e67fa64cdbd3fb2867cf289d7092e56bd246cd7b214427',
    'de81e29c3e05e96f840f496b9b796d2364090268ff2128f07ce4bc55b1cab779',
    'ab9f88400da31d5d394eb1de8297b4d3364abff92effaae35184c43fcd4eedfc',
    '9807a027d2ab2d70a2399ede1cb25fb2d013e8f628e8b96bca151110e5a8672c',
    'b015625cb3c9c84983c38bb20f8aa1824207705875c6668be700ed50f17d028a',
    'a65f1d87a3636d1e1eecf01bb32fbe217e3ef270c41c2504d04c9dc42f811f92'
  ],
  'lib/filemaker-data-api.ts': [
    '3a302ea83fb07f52c9de2fbc3ba6cdf7cd9e7d8a5cc128e85bb08c9bcdc4e095',
    '993a1b675ca23286698bc2a717218b1098274ad13775b3b05c45fbded5942201',
    '4cd9f54d5eec22db1a4456074c0d49175e7c3f3cb97e2b523f76b413d52e2448',
    '09860aaf823c52aa0c77becc33567c1e916d54d40b47d74b59d317850b5286ec',
    '17ff8fbdcde3d5f19d6611305521e9838db2cd622400b8e5b261503e3d79d77b',
    '9202ab82aecbec149f045653489b9274be85f84b74d0ff0e73440600e5ecea5e',
    '99c04b32bc35328b574988d8b877fc907334db674a7c00d3db758c2604653596',
    '6abf62840505aee958fe54cd8738bdba657de423ddf50b9bc664e211b1d11999',
    'eb0db37c2d98ded8590aa8fd1c7298c9f9571881e12e5c052a991fd8f9bbe5f7',
    '5c194dc5116ad626a14eeaaec0c5e8a39ad90df1bb2c4d13151ef770420bed68',
    'b78d1a92008ac4017df957b46c7fdf577b90e666ed142acc178f3520bad7d204',
    '4b2d891a474857a39d7a296cd9e80cf2dad555d13bd75f6f7f88e7e745db3f0a',
    '8eb750a2ca294b176090d99e7fc0a00573b56909e946881c8fe230432a68bfe6',
    '01eb09128b9cae04853b512c1ac6d95e1f0ccfe3028ed52523a53ea0ea059ec2',
    'd5a64767af69cccae1335e9c5b78594ee81b3d4a9fb2c8d71784dde585a7fc5b',
    '6d2f6869b1a36c173a60091976c1f1a70401d27ec4490ccccbef87cd013081ad',
    '92cd0a9d1b3f95732be21eb5ef25f78cedcae41c6ecc9371342ccba4888488d3',
    'ecbb066e4962aed9b012917d4455dd3512da774983c6e3e078a8dcfbfcd5efac',
    'b43abb626dfa0dc2f0f801b4f55e10345f9bc26d3e37156eb8fe1f9771fe3b37',
    '50b80cb13e922f0066cde75d7763fbe0343aec9a9bbca7188f67abe1b89c677f',
    'b2ddb1ca2414f01145abb02ea91609ef81905d7434dee22214ffbd808f7df588',
    'eeaaddb18b63d0d7ddfc131bba336e2b9f9e638a0f7dc6ad2ef4cf6f0f1f2525',
    '4e5691573d512f69ddc992a2a74dd1a12bb9a8e6ca1210748913847bda973d97',
    '907ffcb1c8338f52634e5e33f1c7891ef964561752bfe194282698802e0e47e2',
    'c08ac8ced1b502f66d9cf05d0392a2f6c146755982e4c27d7807df0236985f09',
    'd9df0da3cbc2f1d4f2e6881d6c3c494dd02c132768059519ada93bb38d21a00d',
    '4b744625c501fa8d88ef124a1e0d832329dc09b09e7a2b92610ea6c5bc946ca8',
    '334acb413f1783e4958803b3382170c434f539446624a846c9d20833b7fc6540',
    '41c45ca1869de87e9fced5e8512135156cc9b216209a1dce4d167f84bcfc2c6f',
    'e43dd5d73fab8693029fc63f8b10db47c1c99e1a4a9f94ea7a60b474aa028715',
    'b26c36246ca7256da1aa258f1ab4b5d390e8341fe115d6ee441437b7593c3cd7',
    'c828c83a761c71963a2ff132699c474a724fe6140cf84c420e82f13648b14157',
    '6d1a79e712e382c5d3d9f283a738394cc3d31836bdba03c8d240ba7e265d5d40',
    'dcd6ee0d3ce68696e9879d5698db04cecd39239cf1489713a3ef8a2ecb37bbcf',
    'b8f2dbf6471b711c8229497c040af3bccaee6def7956cb06328feaade6e17dcf',
    'd9133a2b954f8cf04d3a7b9f9a96480af226c8290e90c5ef00cc0b1bc5ed87bb',
    'a0558d5fa4b602fb58525788ab2b16a3359eaeb628c146663a12eca016b9033f',
    'd523a0637cc869941fcc7c7ee67ba7289f9e8199013b94606b2cfd4dd49ce878',
    '574b1c7976780b03485d437da4666f0dc36c12ef97cba6d26b8078b019667322',
    '529ae34c8ec5a89c7cf9603476ea73e9bcc1dd6475fa2a9eba81c664b59741f7',
    'b5157bf6067a27767742c4e21604d53a495eebde2095f3cfac83288c6f08fd3e',
    '19ca3988dbc83923202cae080b33f6aaf60883062e360a1d7ea5e5d5513cdbfb',
    '8eeafea3c6ffcd646268bcd987375d4472999b80fa65d5bcc647205e6c48968f',
    'a7ff1341c23c5d0680e3062c729dc341dc0fa913a98d346feec04d05ed5e0c7b'
  ],
  'app/staff/[id]/staff-app.tsx': [
    '2e7594835b1d8a38043c254ab2a1778dafca315bd295d0ca42e696ad74f3a893',
    'ced324dd87d82a6ff193bc9b8ee53ef22e64f66447727fb2f356a9ad5c87b39b',
    'fc2702f8728c6ba9f81984b8452eaeaa8c0dbdcd19dda407dbf55c4b180b5bec',
    '201d67a21becf2a7aebd2dc31deb941c0731b5de7e71f23aa7b6bea4b42b1976',
    'aeeed6f4c5d39b0a5472e1bddddd426780037caa1c21f98f57e6573343ba70b8',
    '63c6cf9aa3afc7f2b0eb332af5314988e30a80216b7a238d750624f1f65ed249',
    '4c2cb958ae647b980463555f80998e66afb900e8ee53408dcf7ae0e99320ec15',
    'a9356f0c7cf34639a38ec8b84ccca48be6049b186d6280bdbc450dced530ddcd',
    'ebe4b9c1fc9b429b8f9d7795cefb8185f17b0c2287e13f6186b7c44c1efd05b2',
    'ee8d46c12dab40d0bd05f7c59d81f62ad05f3f75a5f242dd759f2a51525e06a5',
    'ab42108d9c1ff01e65c5c0f858360951b2ae40cabeeac9a1c207cbbb70c679c8',
    'a00edd8d6c214c05d4c7361e99bc30f9bc868d5f2c46aeb85a31feae78a632a1',
    'b7f9edf66db84fa4b9cb5799acc372026909b04d3ed39aa0d7946d5d654bbfd1',
    '1af284af9be31e5ca16273c0d6dac223621be8c6ff64975ce9f4c415be1aedff',
    '6465850a3d26172a8e325621097b0385158eb9ebae86460e5a11868acc3cce4b',
    '8e1bc3c41d3bd7915ad629343875c7f983a037a4f20d658f9c99fbad015794b4',
    '9b1201f7708197a531592b2bbe8ea0fe96bc067431f972cba548230dc62eca09',
    'a248534fbd56afcf335dfdbe353e65148a95f0cb284107371bd5612fdeae5979',
    '4f79d3935f6b567cd2dc98c0860253b1304ede3a15d0502da30788fefb961063',
    'edd1dc6c22d0008af7d444de7278a64275d9e713f465d7f20f726f98e084cb13',
    '2eff1940db5e27819071c47e4cb9f8d9d9af374e09c76582b57574698a3e4c53',
    '9429e3b6bc525c61e55b3c7ae86f8f1989e30d67656819e0b65eedee522e02ea',
    '5f287fe98e4317c667ee8dd9a82cad42ae2ae4f5f114d3edfeec02b849f1bc70',
    '55c483c6525d64cdc6ea901deef9a47f5ede62fee4284448911c7b4d08b91f70',
    'c7050a5e290308c3c8f6e92760ab9e6588a9ef6d2da07acddbb55d09cc010054',
    '1c740b4fa14888b0c0e27ba37c1e72ef07700c1ca737120328dda44ddaf08394',
    '7f292c6b0895af989f7c7260b11aa8365dcfb441351e130ee3118bca72b8ecfe',
    'f6fe2c952733d4a0d1e4d0061ffd874046861b57a9eaa13f4b1001f8eeb2751f',
    '085404ffa371514bab2dde46f1b0fc98914dfb2332e30936b2b0691a8cf3d82d',
    '00f41c52aec8e31132d20153dac03fb4cedb4a080750ba07192e45d33c99c5fa',
    'fd0526a0331e956307ccfbe342e1d1f9477b4ec850084c588461cadd7a970680',
    '9753f1fda99d3ecd29a20c26ec35bf56d8754671ce74fd6eb2a2a7899a078925',
    '4212d341ba109fac2fae6099db86582b5ba965b637cbd069dc1821004be1b17a',
    '243c26bacab6d759f5bb8ffc8d63f143bf411616af9d28b81ddfd747a2546f74',
    'e562186c38b8d2659fe68bbf05980a3d10123c2d577e6699707425957d7b97e2',
    '083664e79333b771f2bfb4123d6846456985e67bf0bdaa03bc41089178cf7065',
    '1f3dd2974778dbcde67509e82968cd4bc56c7b82ecf893346bfcc3c98e5f5014',
    '9220cbb072400251647e3368cc2584e983f26278d755b0bc24abccf7f4fb3e13',
    '325f4bb08bb173f36ee826ac910044e670ba88e2782d13a0fb7e81c5c3f21719',
    '35f6c9c0de5c6be64c8ef77f98a86b1cc89cf9383340adcfebb2b7ee3769ad74',
    '630aad6db2c82c3c7e0adb2c8ccb983a60fbdfdde9371f7ae44165f1d70b1c11',
    '83409ef6bfe85e6c1a9ed76b4b6364970ea9ed5c07fb654036e08eb147f612a2',
    '18873d966282431ba5bdb7a28b8e8860813f55f318b0c58f88d6e045d9a12e12',
    '0fdc6c44b637039b5dea7951d91a363e0de619f9f14860ed8dd4055c28d61458',
    '285fea4ec710a2b94dd558f7fa44004a51bdf1aa542e9ed10cc9e2764c5cfa67',
    '4bfd3489b041a328016d376592c62f5b1e2048d8b4f176ffc882cc4cd576269c',
    '812d630cc96f6b1e4c5a8b5d192470bdc6f9168ca458610f1e18822ce46a0a44',
    'c28eafae7e2cf1c17f958790d77f83f575aa24dba2dc3d348cb286ca1cc8f660',
    'ff77036743c72d98fbe2acd8b821ae0fe4c1357462a8db5f2eab734e099c1a3e',
    '5fcbd5cab5bc25f8b4ec57ce12b08cbe9e8c0cd9a7c2efad886ddc1a5b14185c',
    'aa95834572886abb412df598b0e62abd61fb61a2dc46894349a6cafe6259d54b',
    'a3db226e326006c56ddebe933f34155777a9de24ca39e2c3b2d3387f271313b2',
    '8cac6ac8529cd5b92e185765ed0c0988872163b34b22a3191b83af570a4af56b',
    '9a7fd22d513a7718d02fd50456400138af4ea2a11dd2d825b995946507934fe4',
    '11dc361eaff8a9b1b20e120e2c25c0fc2841752b2092b970d7da694a7b6eb7be',
    '5ba82d232378a907207dc10c47eb857a47fb0a7acb2fecc43c644dc8247b1641',
    '99c9f90e4470bf951707f363a69fc59771b3c24f3c977fd5f829dcf217d8a31b',
    'f53d2eed7ec5da8fdfd28cd35b4e04133245d6eb686d4c5b225668fa6272276b',
    'c80310801860f4362c81a78904d755f377425314d4d4cc676ae58fba59684df1',
    'afff4e8589757665219d8ba5f2d53246966075be6e32125bf573ca59bd5d6b40',
    '8a46f9071db0abdec639786c5da32ae6359432253500f7cc9b7c7e14ecb1662e'
  ],
  'app/api/staff/[id]/route.ts': [
    'c59bed56d36ff4a3bc48f1d59e1b513ddea44aa5ac0f13b23348e66bcdcd9480',
    '9864a8f5d183d4839c79f0c8cbf8a97d9570311fb9f408cbde4254e429b1cf4b',
    '6c7b1a201f098a1a9d894acef01eebfd45a436a50d255628a9203202789eaae3',
    '943cef3d1ed1bb68a80a7c727dd62f84278c43ff7fcc926fff39183ce38f7123',
    '84f6ecc595158e80fdda38d382f16187a6d90fb43ca7649c96caba78c3ac9812',
    'fb15ba5e8a6daaf60da0afef9af7da5a45ea4403ea00df92315c791972093168',
    'd0dd7be91eec1848b4aeb543c03f08ac1b1aaa4ff9a58ec8f48b32fdca4fee5e',
    'a4a6bbc7317bdf5e668565da428132af5f3eb6e0dce2cab90ef997c971309d08',
    'f5655d260f8c66c0a26c258ee1ae815a27c161ac9bf702ab39d1f10cb92a6ee2',
    '5821d0dda3b64f9630fa507bb711519eaaf4ebd7683f3b719dfac020089d6adc',
    'ce317bc8cebff55bc493f3152d6f8b63403d282c7e59d3a24dab31dbe53a93b4',
    '7d52a56adf950d5d8fcad054d41684bb61d06ea6ac45e904148d192261b2ce5e',
    '41422de1b5943c20f9569870217f3d250518319415441bcd5c958bc51960b1c3',
    '1dcc0779fbf10c6c6f522449e964470849cc7d48046a14079be5f56e8de88b73',
    'fcaf80d4aa5329eec1982a7ce453be32c3b6101dd87e5fe7742f7117ae3fdcff',
    '1b939c61d57c4b78d6d009a266e185887fe6508c84f03bcdab01c380a25f34cd',
    '5011694a86253c359e5aeb4e44bad25cc60284cc45bc2d3efe71c53f71660ba4',
    'f274ca3f024234da4db162193eb2a2350d35f80079683071e1f9e8f2003b8aeb',
    '8cba828cb064c33113cf6c3b3e0391dece7e54eddd1b59c0e98d4ec3f6e4046b',
    'f3e9d0bcba75a6c3a57d88073af1d1eeb6e9125e7280445d0c1e4da949e3e97f',
    'e7f6ec59a43ae0d5b9a6bfa7fc827e318a0b76c9cf6d4d32eb94e6b66c85d464',
    'd9f154afaecf974e86f8767cedeb0fd6eff76ef9ff39e8274673fb93d75b90bd',
    'fa8304468bcc64705b5bcf53510445e457eb0b518f485437d89ac4cbc989aa34',
    '010fc0741ba99733f46d30bcb7e0986ad110974f74fcce90a01d383469deced2',
    'd4f699bb672c7a6461f3e45dc6c89df4b304fba011dce9e051849e91dcacf2bf',
    '58adb3e230ac9a4e37a3893ee9acf5d523ca4e7cbaebc1bb3cff2409a50b96ea',
    '85b10ff722589488f1d6b8fe5a01796bcee5a1bdd89a13ee0b9d0500874fbd4d',
    'ce2d2a3285da68eb11170231fd693a4763c55a46f2ee63f6fc16c0bb30d4b879',
    'a2b32c3d594de34fb23ee55f36c17b977c445c000d0119f2981e74baf7937e4b',
    'b7a403a6860a96a78a3b0c41e1dfef2e4246dcf34602fb855e479a6efc00af4e',
    '3442d63d164e79f6fdb5f7b235eab4b9f621c16676f1231cb1c514ac0965ba8f',
    '1e77f2421d1547772a2f5bc258ee5aaf43f247588b84acbc8c51902c39797ece',
    'f76bbe0fed0c7637a4827f604840ec83073b318600af331ce34af41451f1405e',
    'b0abf94977488408c1147732eaa112a1912b410ccca116e53da4fecaae800c66',
    '0dd7a926b898bce1556102d435926c1ef7c0a53f76f8f74208440c8ee2d57f71',
    'b422207ee1649f17afcbd8b6b87b893ebfb500aa4be3ffaba99d8725a956dfc1',
    'e2d9759be38cd90146c3c2c796337e224b335029715179d672ea895216d06767',
    '06f57c33e9c1ac03fe09cb5ba4d92f19bd10969a73fbb602a6d7bba2a0e12bf3',
    '3383a6d83c2232ced8c4a5ef97a2e9786e0a947df8ff7e0055f0818a13965675',
    '63dd0551bfdeb3cf1b1e276b8769462406f777040fdf4c0fb6ee8fd356346b19',
    'eb7527e1f1e8b4b29db090add26117de27f51f8b3f2813cb152e9c81f99d4ad5',
    'b5c896abacd3a1bae159db644ee326b95e41142f30ceef8abff3d5302f309c0b',
    'adbd0f17ce4529658f9e96544e333af1f644a8d7e2684c27c00a1c2c875d5f2a',
    '9a6f813bbe4dad5773509b03d74fe2da0065caeced8619f21cbf98723e5e6b9c',
    '4fefc80fb649c60a075543e3543f2a0bfd0556632111e8ec8058fe79b2a8135d',
    '070c29ea226b25b2621cf1717b3c293bd39be69973ae3267113ac327d0f49826',
    '9ca447f19fd9f560068e5a56f4084a265f0069b263caeb01003815fbcf6467ad',
    '94099ba20ae7af0c9e947ccb7eedc3282a14000dfe39c7122837dbbf7c3a1ac2',
    'fd48447972bed3386fa18c8088acb438b2c9af5ea0707340148d4936104b1c5c',
    '05ba5533b6e0b679ea816b7fdf8d900347d67cf6f63961880f568efbb958931e',
    '343729e31e13c08ff30f0063a6ab0651acb4bc83589c32341693bd22582d2d9c',
    '88281c55c2ce8263f3df7d3076d99d0e6966d0fb22eec29554fa6e88a3e4dc83',
    '34b6ba3693d5a77901298b74524f51316fcb107809e59c0a7ab7617fc425e307',
    '1ee2ab7c5f7e8e888c0e6d8b74212ee9c847fc0052029a487e00a0104623aada',
    '046ca456d81db11fc88a41797d548d829ad4c0569f7e9eb7a8b2831ec384a20c',
    'db3c7660ba1d1ca1b69e1fbfa495c049db80444840b8edd0dc90528f4caf7f97',
    'f7547bf5455a34def4f61278009071ab96ebeec28aa13a5f3d9319497aafa9a2',
    '54543b0cf3b63e612894b1a23764582570d52618c9a8a96959d4ece4a384dd3d',
    '2fcb1ea7a1b0dd16843bffde98091b615c1c6724651ca1d10c933c3e3e360079',
    '30db1938d8ae712a775717b61794580fe135417e1cb9380f0637eed8baea6a37',
    '9557fd9bd80436b953c44fafed43a18e7bb814809c569970a2279cd2f748de9a'
  ],
  'app/api/bridge/[route]/route.ts': [
    'b4998650388e8a4496924ed8d30ba456e8a28ea9ba40728a83f495a027d4c1d7',
    '7d06b789864b1dc8487e2742c863c5f04dbd640cb53abf6c773001b80f45cd2e',
    'c2f3ca858ffded17c64b7ddddb301780551dcde878502424f7cc232a6c0a841c',
    'db765508c791c008047769a0dad71e5e88d00c21cedf05bbcbc17da1a6801d94',
    'bae5e6e15dc2a410a731fa520b180bce5c614df45ea7537a44d7f21a58fa84db',
    'c75273d7c698869cbb28e32bb90388a5050f5668822e035dbfcf3bb1d89f92bf',
    '4628714933ddf5f96c53e3ee7705531f716111e833da11d568e51a80e48bc020',
    '01d6b2b5c1cb7dbfb6467184668431a72d8b25e546cd844515552073350e58d0',
    '40abeeabf72b9be375eebf55546b5645e6fda936e487195474630ecd41acf408',
    'cc1868712fd70f2ba4050300f092114cabfeda932367b14f5a8eb9b37e934f44',
    '98d66a45e0d4ead28c9f2c9bc8458fc2f37958fed3c201045d41375079dcb256',
    '1156337fea14c56df9aaca63a1360b0fdcada187b9669159c98f35bd01e376dc',
    'a7912108a722a90e29ba75a0f394324976938518d88c648dfad1802bc594baa5',
    '7e31142c515786c65d3ac57fd1397ec32ef1609604f8c8516e6c53dfee1d8e69',
    '4ec701b432f6e6e2633aca3782e42a675025d000f456a18fcfce166f44d1da35',
    '0059fb97ecc88968cec61f8c6bb749d50e1e3c816019d1cc71aa33a3499113cb',
    '73e95d0f4301c556d420aeb973c784522fc7d78a786f123cf316e59103b98c99',
    'bb10d9f8c1dd4455cdbdfb54ee184e22d68aaabe80cdd5d7c6819217951e06c1',
    'ced0e9eb880a92376436a305942aca7cc7682f3444adc87e4f2a6e7847b188bb',
    'f0de57fcd4c58deb7deafbe014b20cf814f46c20f30d1f92cd1aae206e05b880',
    'e90e3229b0ecc19b4c865a80aacf3f2c950fcdf3386f030be74c124ac708f4b9',
    '321b3b731e1c7af17d3cb99fa12577d3f459a4cf356a1b435e032257f9d4b7aa',
    '4232473f518b3f99565935d8adf3e2e33709a6110588506edcd47cb69f630bb7',
    '6a85f19c30b28f292852166767f2f112ad5bbc7ecfc7ae2a25f0899b0f0e5d49',
    'bfedfbcb74a2f0298eab06b6795fbc96d92ef362cf427443e8a32a5fdf6244df',
    'b81640923df21c10e5c482fa53154c76804a4b34468b3f6368cecc2f36852595',
    '8b619a7c011801696e15219e3520e462ddf91911d3c8b7b805eb0ab54dc88bd5',
    'dfa028b808bf26188b6429e82dd9b6b98ef8981a1e78b649cbe2c5673b344e41',
    '49c7ef7005224125bde6dceccbdb81cf72892598ec8eef54dabafd03eba0433a',
    '8ade80b07fc8dd47e99fb1ec2fb9bb56a71e3f94518517c69b12a4f0b9413520',
    '54eaebd011244a0c2b940aa203662a8d4912e88e1a2094a12fede8c25e2428ad',
    'eacbbb6948b5dbe802d5cc86f05ef03f074110cef77470a99c98ae4dc8029f9b',
    '86369bbf3314eba87acecd2343090124960fb51b685b05d23ed06715965b4f18',
    '4bb79f237f4b3c7f345e05820d6e44833c337471aa168ae0ba98af87c6b759d0',
    '0ad600a99eea34c9fda7231c8a574eaec17e9506a88a6d8444526789ab4f6b9c',
    'f70906309b3eaa39a7951b52cfa7369f8e388d28ba3e360124d1a77bf8d76a0c',
    'b966d59921828c6979a7dea3d78508a3fdf1d2152a70355ef3892e5f12a947de',
    '61e95041203b41ecf4d5e8e5493a4ef31441bcefdee05ca38823fc554bbed5f9',
    '0cc5387ca1d84e348f2ed9c91ba1204829c090a8bfb68ca8bd156aec0ae33ddd',
    '0326c6085cdb6a8c412f8550ee07e0a24da130429e380eb77bf655115d5a0747',
    '27e0365c54861cd0eebdb6509875f607f7628ba9dcf305b667e369c9d5cdec18'
  ],
  'lib/preview-security.ts': [
    'd884bb0fd30aab2d29eedf3827172c42e3d9e419e0ab82663dbccfaae617c628',
    'd59d786c1cd30a326b4833afb693e9aa8b2493f72b87fae27dc36f5ed4beaf80',
    'cd60b381c09d46ab58d60f519de5e820b477a1241da99aa80b4a5775ad4af490',
    '3cca2b5fc2586f817ef36d42a93a368f54e03b2a9f12ba1b51296eee700b9dae',
    '165c5eb48b8ec6126fb58b1bcc17614eeb2df60bab7765175955adf639c84af9',
    '41e78d4573c4de1f980753313abe8e31d3fec8e72ff6d5b70a8f43069fa0390b',
    '03d8708b7f21243bc0d68df91a9061b9c1edf10077b57b9ed3fd56e419c66648',
    '0cac980c63c44c3fce553f97649a846da8230842ddce97edbfd44b3a6ec6cf9e',
    '049b69300094dd45a3413f8e0b2aea9a498ea5105c61b077b1b4f215e8a066a7',
    '72e896808c730ea18e753c945ce6a780a5def4c9e413b9ef0d4261b84a813f47',
    '0d6f39ffe280e6e90e9f08eb7f6a6d78e4185ceb340b8d437ded5b36dfa94753',
    'd86a3d961fdf23a857e55509b9bd11d14e18417d0fa08dd8028cafdfca8cb70f',
    'b83c04da7516168b0d05d9f8c5c67c2da45c2ff4f0bdc203e62281d89a63fe63',
    'c4610a320053a109cb6972f7667a82d539281b52ebb4b00ab79c5603677c2f26',
    '8f40371c6c3cd84bb84c9853fb577dc51895855135d40de678ab0bdad0efd713',
    'ebbdb9d46403f037719399c82e138ff619cdd859a29d59ee1d5731cdcbfc61f8',
    '20fafdcf8ed65a6106e24a5e3d579b069a960fbdee400734b012f3c46fc01ed4',
    '02aa9ecb1040346f010e24c8ec142f84f21424067871708ce8acdf8a8d503ad4',
    '159b198d3793a819f579b8a2728a1c89ee879e5496e54a6184d222cd5b05141f',
    'baf33db0869ec07511b61b9d743695a4fea084db2c85b618eb0f249749da0bef',
    '96b8852b772d0b61ade962c91251acfeb079a9015f62d78f151c14d40ff689df',
    '71b998d21846d573043ce6146f76b557f0f359238237931a9ac1b47bd275834a',
    'ab906e0b74210821af6a08fa0d9b9be85c4675f103f90bdde604945f205d2709',
    'bc19d686c935bfdeff9a23e427f31df7eb5febb46f7a7bd4782529de075e979e',
    'f3569fdd83d368acaafd581477112ea55f85f7e6cefccd261669620cb6dba5ec',
    '154b781054f3be1d7cf69743a8e1a8274adcf8b874583b9ecca5a2b14911c0d3',
    'a2d4d01d28ce6f9a8723c29e3ba14bbc88e96fe3ff2f24bdfb536132c04d73c8',
    '2e96c5b96b6ef6493ed2e8ac2d24b20e1c734968cd80076d3c6a23b428563959',
    'bad1f396036c2b917a7e36f31c743356700df9dfc42cfadfe4b0ecca7867e582',
    'a6bcf133d41da62572a180d90dbe7e390854b0a6bd203521eb5dd3dfa6e6b428',
    '3c80fe2605691b6dc2c05cf94872bbedaa2cd8c02b880de257632c69aa4d416b',
    'fb73011969bd40f6f8a617d9045230ae5e0b1c0efc4d2ec0257749fffa20a6ac',
    '5cfa3b4d387afa501293b5d2c81715727d6b9bcd5858552290e1e79772bd4e28',
    '48f287b2e0f4f8b49a3a215bf8d559e0ecfb3fba01f1cf04cc8e50be827c17cf',
    '7aaf80628bc956e7d5b682f736e059396946d91d638b52329cbd2c8274a7c3e6',
    '3a693089990ddb538e50caa6474c58386ef87d5393590306f4fb960aa5a461bb',
    '806f1ee6b172b854e93770d2b4e3565c74b2cc9524516f7a419426eb86a452b8',
    'b2e468fbcdddd4787d073f6e1a25a6dee64274280e1ce8c73ce6ab75ae8aae1d',
    '14cd3d04db69de5ec43d0b9eb2b3ef314174070954e23297f4ef4e44a500a503',
    'fa8b6ec95ede0dfd5041840a201ad5b0a48b19578ed8365e202d75cb16266a5e',
    '4b887d47407356629a7bdcf183818cf95c3cb7230156edf2c536d5a57fbc1cbc',
    '1457a4c36b4f706ad7efb77ac96de35de1878fe7ae1a06718dc6c76a10654be3',
    '886d3693211e550ae6b7f1685f239427fe70a8c6cc925ff6fb813c70225bf7d5'
  ],
  'proxy.ts': [
    'ccbc00b7f1b58a0c2b79048a2977a156005bb97c96708819368eb23f45a48b7a',
    'b7c1f288278a5fdbc257982489d6c940bd227c3d141f71312364074745a3e7df',
    '4f3afa030295e91cbb8e01095947e4205093adae03c15e038e24291fe11226b3',
    '1c7b27ff4e8689ee426930eb247d8646cbcc5794cd04f2339166f37eab423883',
    '87cfd7059cacc49a2676c97cdf5f73f07264024c6fdba414cf168eb5f7e2269e',
    '0fbdddd3e94a698b41792eaf5452cdc7e02a61914c837df67a8d98a93b73a222',
    'cd1fc65b990f48fc225f639f6e77b295e41097d9573411fd320c5af295127ccb',
    'be100fb78c64e303d0834d1434ed2c5a61365ec12dc846112183f117844ea9fc',
    'c17ffdba2a57be8ab6bc18d104b9ff24d8e76259dea12bb570f3fcc522bc0187',
    '5f7d2cb88ff8edc1511f6686bfb3d7664e8a1b1cadbf52eae9eacf0a60f6f46e',
    '170570430864b0194f72f40dd1a4d9953bfa01d2752c4794b46ddcfd16852850',
    'd67e1c256ae3e93b97a2359feb24b2b4026921054f6d686ed53c06b69bced15b',
    '60af779c987117cddc16d3bf5f0b98a2a384f2fe2db4948cfeb0ecbaeb1d7daa',
    '190c26709f1b2416c36d56b8a029db827b7aefa97b0ad66654fa959f8aa0da16',
    'c4dc469a005875fa23146cb55c3f4f7335159114325dc423e622a99988a362d0',
    '2f1d00db782583d4c592f2e38b4ffc9bbb17608a1c3d79e59b8b4e228fc2ed6a',
    '11fb675042582ba3c3ec2dae40f8774832d4a03cd5a90722f45c0b6024a12b2d',
    'd6dc576d1d54d30eeae32a7e301f962309d7e147e0447b4eb6f29700fa76f10c',
    '6fb535ca3fce9ed223feef8c6ec1a024141ee00fb051aa7744a8182543d32d99',
    'a60b26e874b860b1be5294f5e4babb45cd95fd535f7f3d0ab13e33da84b91997',
    '975d1383fbbbbda3b1ed06bbe7b3bdcc9d5abbdf411dc63e10b568463d640d93',
    'ba7db4b5fd154ebfe607581dce45a82b523e98c34803ea2763dc4f41c90bc422',
    'e2d2ebad591815b88b419ddec87887129fe08883360f33552c170a1ce1946c66',
    '2d95c42a979e80a431c1ece76211ae9bf00f763ce8ba68d918e2d831884701bb',
    'f9208cdec6ce919d38854a9f46639c91e4ee563e3b67c46f42062b73693d7796',
    'c8bb378fc1a050551daeb82348c1dfc52ddc3856fe2a4b73a13d3220ec77a2d1',
    'fc43f81fff055e71caf3a4d9caec4acf5f70d22c216256470d17f48404f7e58c',
    '9bf4ab3fe01d5cf161bf23ea5666ea6b3da3857a4360863b5701a75b8afae73d',
    '6d1ae61cd9170d4be7bbd2425b7d686f828dddf56ff0a2c81d67d390d42f4f16',
    '51d4f532e51015acf3829017c220ebd6d81b42031403f2deaad998d729740681',
    '561c03e57f6ce651073505c23c195fbcdf7e5d26a0f304a6fa69ed858cb0b0b5',
    'b58e82badc30765a9da8157d62c33696b28a591c9c9b29f35262c1080c897f56',
    'd93cab44dd6bd5f67182f989853e3a56f2b562a7f2c866c7fd9d7a62c74a74eb',
    '4e96511c7c029b258d334fd8c957b823d0fe360b8650b602a77da105ae573252',
    '1a6db9a218d517f1b96e0a75edce12edc916a006599348b495be565333484193',
    '82c37687580af287303e7e95148b0d90a4af73fc4a9e2a66d0d3ae5d422f4504',
    '5d96a1e7f55fc343c886e421c08ced7945492fa45ec07c2906738a88f6034c43',
    'fb1ee08a207dccba383e8205492b9c17c6347e3519af7277b3419a2a63ec4fd6',
    'ee88b6f9ac170ee2040eecb7b4f60952fde48c07a94a2b2ee04333e3ee57da88',
    'bba414db92bbbaeec72383ca122aa95b238256eae11d272d35f6f699fbf4ab7a',
    '1447f4ca9ca40ddc41ce22b71e17628fbb3227615a9957e75f809ef7ef7affe9',
    'c4c31d29d55814fe2490bd42c0d31ddc58eaebd26d398057afe8304fdcd46854',
    'ba93f3371484d5e3fd89c67b3d42ccedf73f5e0d74acf891137821e34db3baa9',
    '4aaf3f28ab5a13ed16f225a0149e606c2a8a99aba905323ad201dabafa79f3ca',
    '9ffc7885407d897e8766ff7c6b8890839b96c6dc94b135e8946959bbfc5c5090',
    '6166178a1e9dc3115b507d49478027d87edfab8e80332f3d20c0935dbaf72c2a'
  ],
  'app/styles.css': [
    'a10c7d7ae5bedb4179047e8f04c3f7aac5a8b8bfc83d8ca34dfb4f45581ec007',
    'c00a55ae8ca39bff0f5dd6489c338f5b729ca0c0d4dc9fda27ab877c4ffa1779',
    'f08d4b9e03100a795f64e3bfa897e8edb44fb424e7a4430d8ea3036dbbf154fb',
    '515a2ed74bbbd879104c91713fa7c2f51ef6417c5fc82f728d6aac36384afbbf',
    '15d2d57725d731126dc25aa9b303089e38539ff8deb472cbbafb2818c3c5e668',
    'bf07315f6023a7a419f8e926ed9f7d7c5351527705bd7acdb6a79cc306575e0c',
    '6cfbca26c1eefc8430cce0c58533650ef13d173ba46655462b651b0d0797c52a',
    '12d9335a7c1b4aea281d087e4abfa43e2db3f3a398d99839221b7447926c20e9',
    'e7dec4a52e70cbfca91a3a8ffb2fa81426bf72d1bff8b33567218e99ad55ce58',
    '7cbed3433c7ff43db3cda22a549d4cb8cfcdf11c051495ad3de0160a9b1f3e0d',
    'a14cad6da8598a9a591cba0a0c4af64cf55f4bd10b1bd5e4a2d1bb0e54038313',
    '1f8499516b837e2c38bc0362ce26125fb0c29e69d1e8271b9371dfc9176b15fb',
    '56716b40c59298671f86c53fc80811f337ee635cd0d72251a5fb16a2e621d6e5',
    '24a290806a90cefead9ee012aa3f84245e66e9c0bb1e0f17f49fc9ae003d5f96',
    '3b5c2584c72a4dec15edfd12ed429f049780dc850f83bd9570eb71255228414f',
    '140903d3c1bc310f07c568202f59fd829b6739a9dc4bc28ae2708362791950ec',
    '65110c419e4bf2de7b204daf9eb325d0545702a1c5071fbdb6b400222d708e85',
    'ca0bba84b0b8e581ce7bf7cd6913a0ea7b139310e87d535a68f2066c5bbf7242',
    '12fc16f69cca6d1e50322cae34b859ae51577689be302ee3722015f747c1e8e8',
    '78322d7cce35236de7dc292a0a0d878fdd090491ed793b53775a1e11ceb1f2bb',
    '152fe9270bb17f2ac3ed9400d15d9473da0aa74a269a0051299bce833653cf06',
    '9fad6fc4de8f354cb72c6408ce9c8b980f2d38646a9a9db80dd3bf0238af4dcc',
    'da859d5fd037f59b8d75493934695c62a07454f46570d9ddbc1803af7b799324',
    '3e887d844622853210ddb51025524d3da4c150b31bf91636cb8e621edb8a361e',
    '804cf7b068d2a21e6ebbc94c60c9e60615cefc21365ff5dacee17f44e8fc1f65',
    'e8582db27f4cf94e2278445449d3c4a260cd236791a1d6f7410a66074220d581',
    'dde16e0792227755d09e612c885efb945fcc90ceb53f85e6c797b9689ac28108',
    '7bd59ac62ed2496b1c792f9d592c641a586c7bfef53de6d99c2528cfb9e2d080',
    '265a663778714d61fdda67c87a8654d77c5d2d00de9f70ffcbdaebee8d93df02',
    '36c4e91a405a33203aee69620a4d166b5aa580c386a6668b0d354c6009b9ae87',
    '534549e3fd9c0ced755d61b46e378ee82fa8ad1a501afcf501ac5ce3f3c4cff6',
    'ab89e5fda08bdb941ba1699c472f93f45f94207d45b9ea078820b460514cab52',
    '2b533b37163835b8390918c1cdecef12acaee21619fb49b7185862d3421cfd10',
    '5dfa0cf911e8c0b9d59e19021ae8bc15b19812f1cb8ea4b5eb95b994c7efc40b',
    'e56ea71c36eeb79a4c320f631c947e2e1d069f4933fc967a66dbc308c1039b8d',
    '811eb43b49012dd959ba7db98b785c3a4de6d57dee05287ca18dfaafcacb71f9',
    'adad88db1d373d98299226ac75b20c10e6e57da31e34d3f9150959b209b72f25',
    '25bd347c2845491ba79e06da1ca67cdcab9f5777e551724fe3d432769553e0b7',
    '043f26f3e915a3db0682954a11b06c1f1e0c37f7c621e318943c67f51c0b4b22',
    '4648c523eecfcc917312831c4dda0303fdebe3738de4fa11db20179ea13ad318',
    'cc2c205320d69db211d3f493e2e4d80d416ba73745ed1f4fa526519e419a5091',
    'aa6238e0a627f753b96b9e4344f8236afdc7d682453f02674ff3fbdbf2885dde',
    '1348f656cb6552c34a07c45b9c7d2b84c58227cf50e8748d10299060a5900f19',
    'b67b16667eadddedefa5d3cd14eddaa7c854f0a281b12eeeb474b3e31dc11fc7',
    '855fb393aa04ba7584c1b107173ec61efaa1171ce8f8ec8e1183e65134bc4b56',
    'aa7cb402804e506ec2e1ccfd3aba7fd2a96ab3a7f5c3bb1766e4529955a10097',
    '6debe8182607a358ce23d0c983cc95189fe261a3762c0e87a982a1836b0b4d53',
    '10fb21003704fcf345558127fe8315c06427106acbc6cc1a751901d517d5f9b9',
    'f8abbb060fd42bc21d14cae67878cfb0da785b0f193df6686b3a15343272a727',
    '8d1906424a351feb2714622a300a02569db196738a6bdaa40c3afaa283c250ba'
  ],
  'app/layouts/[id]/page.tsx': [
    '1b4b03d1096f273f328cc77da5580b2e6edaf0749e4d0f26b774727cbcb4668e',
    '313d54f7dfaa43289a03292256c72f992d15250c8c354fe94ab121593f2bd972',
    'ac9a77157182f379fe19a1f4361d1f63ac0f7e1bb7fe2ea4c32ce323433c1c1a',
    'd4613dfd1bf3dbe6978bc7819489e8c5e2267f369573be4ed10f708c2a25a0cf',
    '4a7882e3638ccadf65d48b1fa7a16a14b98df4009671453ea82f4ce18159e895',
    '167da245a60540ea0f64900f31445424f4dbe6c025a525e7314088f4d0b8f3de',
    'b1511cd97b2a9578d29c979e1f3cd4d824558af6b6a998019e1f119f607cdec5',
    'dcec25cb4a48333db7d9dc07cea9b84008dbbd2de2fe0724b864268c81e261f6',
    '86c82b206e05ab63cb5568634195287ab8328b8cb26c014b3c0a3f6264110788',
    'a6ab9fcb8eb66ea812806b627549b0f07c36097fa5abe557c411fce9a2239fc3',
    'bd33d45c534821e99c156432ff03b531aeb0422736ab6441148331a836ad6092',
    '35d8db2fdb9378859831436abdede048fb9feb68809ed0e35bd2f66c484c69a5',
    'f045c5d62d92336ac6593c5c849f2538dbb8f44879cbc7ed64726c698742394f',
    'cabfc0cd25766fadaf3e1ea2518a12253d7123a3cb09f667b022f9b2f3352b54',
    '9440319fa47b1c6c6d2a76760330db7045ebfc99f4bb023ef3893bb1f61a8cd6',
    'ce64f2514588e5aa4fb17fc1d624b4c85d2aff0329b0d6bef5e0de7eb338557e',
    '416bdd04313466781345d35f930cb25a7820663b3e538486dbf49e736e311d63',
    'eac008c658f6d4da1ec109de26694b52ac6c3d73a40d8631f90755f8a42efebf',
    '8d5e7373f81adaed789c02dcfb9f699e603aac252da1bcd7cb10899e74ff0ab7',
    '5e2ef1890169e87191e02681809f7e9ca6ac854d3e9814124869e1b6236a6a5a',
    '7503a6fe34d6167baf6aac86877d0b255ceade01c18f58a2aae6e0b35955a533',
    'c2f221979f89ab1b1e3cd711cd27d518ced58a498061b00992bc53c0846b6072',
    'bb3f0c7e3aef26bbc3dc57d1e45719751ae56a12b6d97668dc6cdbe92cf7d846',
    '3f9ca0b25df704f44f8f3a6ed8c3cbe05abaac40fe25641687c0f3ba6860e47e',
    '46c1b525140831a37f33f16077ec414a7b088c9bced6a98ddf79be2dba2ec8d9',
    'cca179a5f1875e634e4455fd6464e769c79134b2f61028eacebca7fe22bff77b',
    '7319ccfa272ebf04aab89ab696199622802958bf7b1e83c385dea84a4643d322',
    '9c3a9e6a5e142c2fea1f4f9059f2f7699ec2395fe2f3922bc3ac02b4891f5d02',
    '564616bb65759181fb42c16483e0af28eb53f435ab4fb9064c925f2cbdc8d4bf',
    'f6745e640ba3a3952e05c77152112b624a392e562962c84372f10889db63b73f',
    'e07916cef1ee17cbddc86269d3a4fbdee7c04127c1231ae520ac7b9455a63599',
    '9a2d4cf778888623657bd2a055600af271c8cf34c94e0f817c28509620d4bc82',
    'b147074c73e153a59e95c9836361e21199ad98298b0cefa6ac53e27bdd76100e',
    '1a5087a2f40b8571abc7b37149f8ddbbd06cfb78b930948e4de592936a302c56',
    '5aed84a0307dec28bd633da010439eeb037847774594a1463bf86ea54d219ed9',
    '3dd7bf1534830fd99b659b73fda738a5a9dbe6a38ae54e53eeef82a6dce5e6a0',
    '236d280c5161d47c3c2ea714bd5ded758824a6657dd4df4cd4a5bda494958483',
    '7c092052a34c91baab19662f4c4c704e47de3431a5609819c7d02cd8ffdb6b38',
    '67c9eb1b47a8345d8b7008bf16add286cc089c726913bd0875889cf829d975f8',
    '729cb30392b34ab86e74ae85ccbdd71128d36f4e92fd73f99433f4cce06fe56a',
    '0e1c3dc65da75a4cc8e3d1b9340fc5e35783669c30314ada778d1f4be3570cca',
    '68c151f8af2d2e9228501e1251117389833ed27ec7431ae2297d38fc33ccedbd',
    '60522455413913d23de7af7cd01db037af121f82fa65d86f83f8db7c94568343',
    '4a1df2e54c61b66d921b3bb788c56e9e65e63113072a7cc57986159a50e66ff3',
    'a190eb9117345247ec356473842bd3a8a813bb0a574eccfaf0d860a61a882238',
    '94eba18f6a03614ab02ec50d6211beab4acee9fb8c0cb1351d08cfde1aa09de3'
  ],
  'lib/bridge-client.ts': [
    'c077819a7f9191b80e98e1311ed18d396624eef58962c3fff32a40f46ba58924',
    '3cbbbb8ef839f05ab272b578798979baec5ccc9040462dd7fb016aa56ed4504e',
    'f50cc80b693be29cb4ec233106e5fa80edf284b5bdfff55b028a47aa31e458b9',
    'a2ebcb93695117bf02db1038d72086d90f0854ffd7d4cd48329fb753e75be199',
    'e0253ec75ce1dd79cef212a05f12cc4db4570ffb5cc8f36fb3775f9ac72f323e',
    '4c1b977065ac9689fc4992c7139f685e16f6489240d1f195ebe4044c20e99b07',
    '7823748b4050231a7a8bfbc781181bab1aea425a5c5c6855b06a5d7f0918d1a9',
    'e43af510f1160deb036a789425475d92f757c46caacc43cae613aeae898b2113',
    '1a2aad8b95024684b8b3949b3d06350b329dd2f5d0b4e07764bb5d88866c02c0',
    '73c3c93d26a832f8e3b7b603fe17d8745011954ca2bb8a9034609005d2ebbc0e',
    'f5e789fc679307d814c72243e5e48434936e51c1a06f9a0bae1ad8aa922af4ba',
    '33d1af667c81d36268d91c70bb96969d9f7f6dc8717ac83baa55467e8bae1a50',
    'e20ec6c120dc62f4314262b3b0bedf887e821d28fca19ab8d38b505dd7e87e2e',
    '11abf63671f3624f0fc874b35b00972a110290ab91e62499a693b8bfd8e539ef',
    'c8ccf0637174a446cab2205c8932fe34b970e31099768cf83315e00100575289',
    '8ebccf2200aa34ea478d7bab315e96fbdffda34ba512e4476175fccc0c30d988',
    '4e1d7ccc9c2410ba44aecbd230a983a30d540cf9a56b54422fd5d7834385dccc',
    '45109bc8a5af8725c030385f73d9bfff19c0e6a07afdfa54b575ec3371b0c589',
    '80146bf0205a55580e3df27c3a92439f459ad0d5703b6ffbbfd2f03fa18cb51d',
    'a6c15f13a5a29eeba98957b612e29983662f65bae193a462ab8c27d04a90bad2',
    '2f1d8061d5d3b1eb2a8a5702497627082c59ba118327ca4466b77204841fda2c',
    '096d0363a098580f5f892f96e37463cb37b231b0638fa6943e913f317007515e',
    '237c98f1d6c5bc31c46673ee7205b6d01e0053be467c60bf4b421e7d7bf6f7c4',
    'a85841f2263b0f9a4f8bb6565795564b8d1354f4d85d09261a1a7178ecf1c580',
    'f54c18799a02910d34b198a2f1af0b39212902c1140f97b7a4a7056b26991f30',
    'b74db05269f05f243c3dc75165e7b19082259463d85eba182d400edbc498b708',
    '5b674181928ce63bbc232294d50cb64435f6a7aedd6a55cb45bf18d8b3f82ceb',
    'f8c5c8cdb7c87fdea86e699b0f49af9ce9267d4f9bc8de7b10680aae702a6e22',
    '4578a2e68f6534d4a891fd850ad2875100db857a5bf7d256df869c6c41e39e18',
    'f9de7be3b901222d6974c6cb940c721d0466bc92e6ad75e03fe518bfa86a8af1',
    '4b0b654a6993c896eca933575b6fd4801d59e505315a7a2683e876d678157389',
    'fc39f1b66ec5f4238710255a7cda23d6428791d5368e563b90a01ab3e18b8838',
    '08a5ff0134a2b45637032745f5ae8546c828bf18046a6f27f00801a2289347c7',
    '42e64b32edc3e6bbaca52ec67340f6a57114e158ec1422285d2d8d4aace4613c',
    '61d1350503a55e64deae229de218021be846303f71cb46ec60727a898e5831ed',
    'f48c39f5ed6fd768331200aa52fa8ddb34d2fbba32b616587d105fb4c804fbba',
    '57812e63112432dc659891cb7e6a3d5ca1af8644afa6682c94e36977e27c9f1e',
    'ca310aee4dd3a3238299384eee9735db8475d62e602eed334971ab5e1ed1c69c',
    '78ce69bfb6f8a5311c1638f549a9fbfd026e3be7abb80c899f750332a41edf3f',
    '77176587ffe021554799049bc0b4da44d7fb4b243e06a6ff1c5f162b06eb564e',
    '2d96b3d207e4bba6d14d79357d1c7da71ce1acd9bad0f53711c5bb58bc04c5e8',
    '7502b07365ee349defa18e889e3615c148ced4d0c088e5f5e34d65b9ebac9b0e',
    '0383e7163710356dda8c0b64668f6c2a889888d09ff781e6c749b516daf341ff',
    'c8250c399d92a65fc088915ff0368489070d8193f02ad63112e9a4398f5e3421',
    'cef8915c2c63c05c7cf9d1e31f98575198392078d152984e862cf7c46e7f4877',
    '0d0ab35967b2ec9867dec5988aa946a07f05507650fa1a444dbce5aa3e478775',
    '90b3eb3a3e75641a11121ed41fda0d79d0c34a5287e049065086c638b5d78673'
  ],
  'lib/runtime-data.ts': [
    '8aa370e5cb146692c01530f9786397b0f929cc95ada810d79cc049cf5fbe2eed',
    '56291984691fb3fa62067fd7211eb2bf72d8e0fddcd2efff488834a784a073e9',
    'cb82a6d6f7dfa2213a295123dd651d2faea490d521e68db14ad10eeb8b45b35f',
    'bd45f5f8d769f559a7e01508dc89756e8c3ff6806bf11b66dc3498eb8717c3c4',
    '22cad0412d5a831000a671fc210edde6e7eb6285ea49356981b4e80d9ab0d729',
    '17ef4bdd043cd5e61fc23bee9516acb66696f4775f53c347048277c32693de3b',
    'da5854ee29102d44e966881ccdc2679afd1691d12eee0a1365803b86f0d6ff82',
    'd0c19e1992bf77583343490fd7e163e582dcfec03f2deb4d9680cdb6b627e9b8',
    'b2afe833d53d11acb2a0e17e8e3b8e9e0c7f6f929d24e0ddc503f7fea6fa1036',
    '2df2769b31c53c8432ad0ed84b8582933f169095ec3af0c9d3caa5a7ce456861',
    '45b891dbc1eb3ae905d0280b2b7f5caf00307803014b001e18349dc14e99ba27',
    '6c5a2f8c55883466f561dfab1ee8f7d64d05e88e92c4a56596bf96b54b0b81b6',
    '1de178ad56c2869a587e3cd8e7b6fea5647740ee4a8062a9fc37f674d2082d3d',
    'fba46f1634eed4f7acd211242de7281fe53118963f36dc1eb42b51540b09be25',
    'dbab1bdb03c72bf53ec0a659fc39384be62530cd2c988b20c79d8c3009c44e18',
    '094eec0137146b496c5359bdb2a0da2ffb1c58ad1e253823c68a02733b8895f1',
    'd3a6e6db119a4e3d36d4bfcb9dbc7f323edc7dc3ab97c0d8f63b117eb95f5ea3',
    '4931d843ae55d1fb5afa1d3d4a3f131028a2b258dab52e62865bca218ae88a9e',
    'a4cb320a683095610e3f5845e6ca4cbdcbdad4e9985685001945b4c958f7d672',
    'f17836f4b3063905ddb8a3b71063fde8fea37bcc8e508f8cbb7d996ffbc6ce8a',
    'bdc7f693cc81bba46f44e85e873c1f882fb204b9298dacc7663f8adb615ed141',
    'ed329ce9b7500406ed92bc61cbab1138473028246297c40263b27b96e81387b0',
    '04c3dedda9354139fe99654279164405c4a37e47d0f07f0775e33706516febff',
    'b66e717038c2c2bdb7c3b282e0e58623d727b29ca0d6dfe9a7ca30c3776d2b5c',
    '49d358ebf8dfa6f3f98345092e9b337105e27c5be97d8d803106d8a111eddf5a',
    '80937743fb208dfb2407b75d9224361c5e5af799208ad51c028997b59f9577ef',
    '2dfabeeba9379a9ab5e0f8529b87f04e8f6ea8b207a98e2c94395938b3c5b7f3',
    '68c6c0db6ae21127974fd76babf2263de1e2f0de506a1ed9d33455ea6c46d379',
    'e7633771fde14b2c1029434728a2ea1d9d77982be5b78b0969295985e6fe522c',
    '02400880960e1e9bdea3d04b9072e013627b4fa04c92f4fa3b3dc1a9619a9fb5',
    'c0ca958d0f7e5fbe2690333085a9a28725f2087002eaeced7da1c530281ca95f',
    'bcec05ae602db393338f1054b65874608c0877f7d57c5fcb9cc4b7085f05d863',
    '7b346f02a97cd461c37dc4fa799b80ed748235eee1489cd6245f59837dc3e8db',
    '09ea2a66517661838eca56c475440ffec66fd0b4fe01e4a46b2c3dd2aa6eb58f',
    'cf1f301c40be22043b0d2b05bb674884abcec2490549e7a4e48e29d85e2d7d08',
    'f81b87b6c9a126a7c50471b30159c48c19035ba28bf715ddb3e3331fb48db5cb',
    'c9c293591b1eb8c2dc89dc2966c509f006c96e94a32cb99de974ee83aeb060da',
    '22816cc6b213da47b2b9f1178801d7fbf1b0383c8c7e5226d7c61d5e6ecc57ce',
    '6c91813a0cff0ada406459fe7c421d3417d798aca6959516011c8aa7feae8fa7',
    '5e6f4087f35b7f7c7685942d9fea8156c73f78ea1eddb095eb2df8e3abb606d6',
    '75d507ef6ef7d73dce62a557adab34082df128708f23f1bb393515507579d670',
    '47a613811f06d4712b0c94935e33da25026b31ba5839897408c431632ba75bb9',
    'c71dde9b44e736aa89760a20daaa9f56fa8cbaec3c5d17804c81494871b3cad0',
    '92fcf872d920756983b6a4857bb444f42bc106c9f6494f1eef497282b61221d3',
    '195ed7b6729a1552b2ed4019c6a68d09a47829a5a1feaa5a6a5462f55fab1b43',
    'c2836b862fa9eb1f313293da739e040da54976db73c5ef9139aa693274368295',
    '2b6fffdc68cd225b21bea91e0ac37aa24ff7b048e70071af489119d9b698d348',
    'a3fc628b1d525c3f91a83c098ec4175ddb0b35a500c93780adb165057ed571f9'
  ],
  'lib/runtime-behavior.ts': [
    '6a9d0aedbba4ff17c852a1ca46d4e008f28b72185a1ceec2fe5108257c4c08e9',
    '98a8a074e766f14b478ec88b8f2a48e97ba06df1e0c64183555605873b243081',
    'b035ff6b259a4a09d5c4b61dc0851c915fc4d4ba81c6cf681800ccc56a033a60',
    '3cdbe1c7fc57125f449f90cfabff02dfb76dbdd9ffbcd426c3d52bcfc7bcbae0',
    '8d74f0dc280c8a42e4e64e1b47a0df0d11f09beba8605808c5263a81a6f3b94d',
    '84f4d5c3c7c0f01e033d48476e419150ba1ed28fc28542c61f319613f8d59609',
    'bac62b9460c693e064c4f0e516d6e2f382c7a22ed21548ae1a3a59e633dca2d1',
    '74a2c6f22d6d68e83e590c3f9e5d3c3772d0877db9d8d73f308598057ec5bbff',
    '8b70dafeeeb6444f885b34e67a6b09cce070334bffc2ca787bca60c2bf8f7809',
    'd5d55cbf6d9b1c3354c52250a7c2f6225b671d64a7da3d8912ebce4254618468',
    'b987dec8f8c24a803085e898a9ce89067014cc0c519fcda27697bcd18b1622b4',
    '045469585b413912af812190442d2c172edb444eecaf6ca7220affc19866f370',
    '3b0cffa348f233fe7f24904fff98dc15c5165fa4b72f2fca7669213378ea78ee',
    'a4ba116cff3901cdff341d99664aeb310a4e8a0b217b84782cbf4d4ff5e11d98',
    'eeba5838cdb0df236ddd17ec475bc723024a35109df6fe6ecac5862d6563da2f',
    '467c9eafef0bc1462232f5a1da8eb0313c5eaa8abb59053373f2b3a104208f3c',
    '17aca37eea5915c9898b520ebdd88b0c36f70eca7c41492d7b7d323645a63410',
    'e559cbaa68e96fdd135a5c94560418b73cced1e9c17b65c9a2b0373da1a0fa80',
    'fb93a74e718707b35d22f270e07a1e4ed5f56eac8641d33c7b75e2e1695fc9d3',
    '8221b06d4088599f3f60173a56b549940941d4c21db56a50f260ad282e351cc0',
    'f341a161dde869ac2df8d575c7e0ece3bdf7b0945144cea24cd184db528c0ba2',
    '8b23781da7735f141cbe223371aae0b5434aced48d17a7458666d74120c2608c',
    '8ef0996c4b3971c0f8619b845bd1d23238404ee220cdb35caf407497f2536fc5',
    '0cf1f821cc8d5ccad617b322897fa5bea59952de816b58951cc775b20def01e8',
    '8fa46cb71bbc2b2052291c300697228976e8958096b342ba4e23b4d580c3dfcc',
    '561368adb00b1e0ababae070c284112918066f14163216807d6abdb6fab9cd57',
    '0579416e96eef633401f2654c70c30637c43ad526526dde53ee55b1bae0fed08',
    'ecbf8b2dc715f14b3a28281677d889d03eb80db71c1fbf8bc457151a89126852',
    '8e5f80c3547dac0c5a439a3c3269d9480b5e10f96549bed2782d4cf1a08b1971',
    'c4e10a224b86746094e3782d383b12c35abe861fe4b01df89d0c30b1abe2bad4',
    'edf473ac93c3cf25e6eb1dc32a9c2f2eeff6b282867623321e305f89dea68de4',
    'c4e6f5c719e0aaf03f62273c6e02968dca0b209f0b277dc19d9bd92f09f91c9c',
    'afa324884f8dbc4333b3c59510d2e32f2ced320e02ded0a70977d70e99e82ff7',
    '5786c2c832f31bf85afe1586719e177f7ef03db84a42fb7196be971830431b85',
    'f093e31b8cadd25f53ff8401b51f85a297d4913f9e05d01902f1281fd42c12a7',
    '5499ef4a353cbf60ea3889339998656f99f6d4ee7951c5b063dd092b8237adab',
    '783a5d547259b648bb4cbf2e0713a92256fdb7436ab0ab658a23681d60e10d66',
    'e565923ca43487df740e5b24971a31749a1ad2d3729df802387a7f33d286d157',
    'd2410930fefa456b8f6e10c625ffe66565965318137b5d7916ab06aa30f6792f',
    '2abedcb47475bca699959470ed0d548535d590ddedbac2c6d37d33c007e59496',
    'da4bd49650e65eeef71a45254c75b5ec34e3ca65cf728215c27e4ae8529e01d4',
    'e9cadba44c22e1a8a8a50d8f7a87b379402a0d4572c86006ca961f49fe5a2d05',
    '2b0e32309a0e0205eeabf4c5919c5995d15fc429f62be2dcdb9546880f2117ec',
    'c8d3cc23549fecee85f738425956427ab63ab56d4d426abeb2b08a202027f5f2',
    '7045b9bd54de540d89fadcffb385f26c80cd7cf22ef224faa4995e317c505cb4',
    'dc395bcd6129f8e9758dfe064c0e709f51c53e61bb7f0d18d33f52b2df00aa21',
    'be42b5123838a1dd3cba8caf4144cefd14d4ed6e43d1302c34364dd957108edb'
  ],
  'app/layouts/[id]/runtime-layout-client.tsx': [
    '7da0e9f7be02bbb41d460a8b7beb3092194d0c951c80b57a8fa19d872b3a9dcf',
    '671e85dbb969439e9128827265db411454c0540d7f1b4c7807cbed983b3eff19',
    'af043b1732695714beff33ba56ad162cd3267191d90990bc856702c2a89aa234',
    'd9c9bfe748179467d616281aee05c944bd2a78d6a260e3e3b9b2897bd8176f4a',
    '6becf8abb393e1e501f75390540b0fbefec17c9ca77803fc4f9352157a67249e',
    '12d62d25e10b9a94af9e23f997c0bfc1f522c5d50906d67cc6b13a10de6748e5',
    '40c2f2e4b688c23049ecd70ae2d707766a079953e09134c3ddfd13e7fea09a5b',
    'a0cb143cc37ecc41db012951881277e7bd5cfb413ae257ce5ce7909b40466d42',
    '8e4ee2d8871914d66669a2b17aa72502be87a08ec021ffc96dd84b8dfdd44a13',
    '3699982b4cafeee34798a1f389a70236b8fc44d280a06497a720376da8ed561b',
    '1ba07edbce098c6d206bab7538fb453f9a5ab196a583716cbefa9e1001b90986',
    'fb4d98cf46983d6a2cb000623765f90249e39a01d5b772d99d71798dd6348732',
    '1bd7207407197d4f971c5c884337c90909e576e9f8ec33f6212315350b32c8b0',
    '2b8ac372daad6750dbf9cf34e282977b28aa63749f657f09a52c66a971165010',
    '43822647922619ca2bb7bc1d9794dfdfa99c983f0eee3c87064d78ac2085d36f',
    '374023c943a8edf32d926ee9b12dd32a51c12d2a0d6237cf21fc96f558a600f8',
    'e060a9d73e18eba8c1a3612d6971aa45d20c4d7df2793a29b89c84123f2d291e',
    '2cedbe5b1c56a68e9e482b409ea67577f05235f31b165f055b827f3db238cc2d',
    '4b3407807ba26733435e28e11d08fcce447a48884d503494ad8058a950c5f7e8',
    '23286761db1ebcaeac5ec59b91a583d7eed36711623c2a34b4d762f40c6f4390',
    'd8759f9a1bed6511bd117e4fd96f10540843414460a6a5b14b6871f793914cc3',
    '175bb91fd095083c06fdf8a1fc2820c2b4b683e2a47a6fbe37bace4ab5611c8e',
    'bcfe97c832efe9ddcd6798f16884df0d484cd49ab9014f58bb86c49ebce8cf62',
    'c0fc493c82c50c71accebf11bb4fe6d2842f472fdd6e3b3405918ceed40d9ba7',
    'a954c0b346f9dae23f7d8f915e9dd72811d491d44c5d6b5055460a4d5d232b49',
    '893e125a074598447fe6ae1387b44d906e6e02d5728e943590dcc9a977c616dc',
    'b3d5c67268b5385e6ebc40f71972a71833c020c78bcbfe0284d327b25e1f774c',
    'e23a85a6a6b03bd88daef7a5264186bba4d4c4d65381d4d5666857ca3a5fef74',
    'dd392d0cbfc4962753cec36d68c8f651126fb489b9ccd16629158d9461413776',
    '4fedb1c3a98aedd6eaa5dd344c6fb8f923675b0edd9dcb97cffa9c2e13c3119e',
    'cc66b9231df323fdd925aff7eebc81ad9bf90467c33eae99ae8e71094be8e2ff',
    'a0f4d5fc970fd2e048910a7e9a233a4ca24af8aac3390e0dd565f53302c12223',
    'e032aa4edbf63ae73adf4d76a9e5e8f2702b4a5b91cbdf42993826303c0e8204',
    '33053ebc4007a83f52dd6dbe8ed79df48ce9ac961bdc69d7ca16867a87e2526a',
    'ac9eaa0ae4978c1ae2b1cafbe98aba84519b7a931b7576433e59ef34ba06c3e0',
    'c79733ac78916372a2865c1c18401763e92d43821e9a329a9bb665ed0f03d117',
    '8af32b9a6f63f80419a954eaf5217f4378dfaf99293e13fb0dd0932c9aa89906',
    '0c551da0fe2030180a410163b4f493c19f7db7863ecdb052244598a1b36c9f90',
    'a4f9a5cde4653cf60a4be53bba83359375ac29c664468a38aab8ebd194b8a36f',
    'a6492fb7c4c355269ff715ced52bef38cf2f78593b060a6e2f47e2ea62a7b71a',
    '2ffecae66eb15f1b3315842dc88c6a7c997d31b77cb317ae1634dde857389c8d',
    '10769909944139603c918a71c6a258fd905807bed3e92edb691754254a4047db',
    '3dbeb4c3160f35513744805e66cc53c1f170d2cd786a2a4952c1652150c66688',
    '8f86668d623a05d5f091a7802d8e8d19c34a165664ee07aef1e5bbbe04051f85',
    'b866db00036b5a0fba5b9b7f674944400e60d13f550f17a7a8c7278014534ba9',
    'ccd54e334bfe5458873566337535986a8bd8429e6054536cce63e14ba8d93f46',
    '298d8ad9cdbfb478c485d462fe7f369bb593af1722b5111163428fada5757993'
  ],
  'app/intake/[id]/intake-form.tsx': [
    'ab642e4d349dddbc9f69c16cfdf764a567fb792bf257d8b00aadb3bf8a3060f4',
    '8d2c6bb49efb019b5a4c27e37e3288d9955c06067418157f8acdd0373f884486',
    'f9b7bebfba01577585f16b4feadceb03a33a99b865c58d0e9ea4629be276feb2',
    '6bbf3c171c35851efb67e8f91f533e01febeb410385132d4080cfcd896b9cbf0',
    'eb7b67a7982d5e7f5727b55a4d425412e453144c4eeff876b1224b5fcdecaf3f',
    'a7beb195ceed1964d19db780827340211c0eb1c5761f0b6d62c4ad84a0234dbd',
    'b817b5d4bf520b39ca345b014d4345fbe00fd3315f03b10e37bbe895424b85d1',
    'f4a407a20d5e780f82423e21d45c188fbbd1ba58e418dde67d1fd7fd056a5aad',
    '42c8f1243a0590dac76e87421ee31ff955e0323def5457be1c6bd2ca4181b96f',
    'ac5c9f077d757c4e34008e69d6832b2b5964d4de411534968196379da2900194',
    '4ab463ed2f5306b2c0f4b39c0d6538d41b0e674259bb54b63855adf2fa1a55ac',
    '63fbcb20bc77000547e930c8dda636a8c7dbe7ce5d1bdbb5080ccf2d83ece39e',
    '528b913c2cadccd6fd0d020fdf85e6fd009dd7b92dd7862e1a3ae6a32bd5e001',
    'd94c67e8a03003fe0fbdcfb52f18259f858f0c459e6d4442312d3f70073fbb5d',
    'aa6512efcd8f27e4fecb6f06bf5ffc7cf73ae2e8f57cba1f6106f7ce76ebafe3',
    'fdb7ada3990ed1324835990e5edd226f5089bae6f2fd092ad1c63e2be44b5fc8',
    'c8ca702f7bf347deb4d00b6471d1d62d0b9a93204e726383635590b34ef58fdc',
    'c4d9253d22ddef116b77ee8387c3b336f18113190ac6b60a7ba33c4cf2eb6079',
    '5e194b94d29bcb01d89ae4b81062f3e93f17b1cf462d8e4f3ea770a05004bae6',
    '47e3d2e04aa66f0fe98c6931141d6d028c7e1b83cffa34b1510dc74e7a8b0f1d',
    '76a7a334d55058ee290e6fe01c1f6434b7d9a897cca2d95e1b1e2ba06171edcb',
    '753d5b239957f2a831500c276c8a51956ef1c93706eddb468f531de0170b9b21',
    'a8f2b2c047817c6febacfbf5aa26d7d09c7b617cc21c614b01315ba121919caf',
    'e29fccdd70b36326d1515f951c8d0479a3c8883d7192e16f832d3417952b7666',
    'cefca5135e6b20869cbc7ad6e4089dfdb8af514b72188d0d81959a46d70a26d0',
    'dbe486f58622432ae4edc269fca948e07f027b6437af42867679e09dd7ce0d1c',
    '306dd73afff37711231b93ec1b1d5c1a30f008aa429172031f9eff72127a8411',
    '39a9403beec2d80726dc04a42b6875b1980653f5b036b876469d62d217cfc785',
    '42af2157685c80e3d85ad86eac64ad1b372ced3c3c659abb01df363fd0cf736c',
    'ae9a2191585afcfcc68d38f8ea47e35821eeb293f16fc87fdc47a1afb1974007',
    '9ea8487d0a33c6d08e0cc0f88fff4fcdbe4bc5b673ea85f7593b9af7e5dd0bed',
    'c60ed5ce542fdfdc961311ec4557968280a6a207d99fe6d182e6585798392c7c'
  ],
  'app/intake/[id]/page.tsx': [
    '6ba96125535063bb552a959e64dd462f359684104c5e42b7fb2812763550b18c',
    '0c271dbb6e154bd3bb68e083f59a18b09a20bcbd07f7ef3bf73cee58492340b8',
    'e39d6dca67c9288eaf07d128e644d42a7e5951b6dc46476cd046d4abfebb4a4c',
    'f883d62e8e89ec407606640f48d8efbe7cd3dd10c5a91c3cda787995f5834bfe',
    'a18b136f7a89e0c126cc7dc633bf1e3fd468437c84a689fc487ab3c1aeea8ea4',
    'caf131517bb6f7c77523b8d696cc32db4f065d0ea1d4976793205148bb86313e',
    '0a1676d58901fba0d76aba323c65f949cd6e18a1b72aed59b53e4f50108fff18',
    'c2ce2c92b9c7219f3a4e0134622a3b98c9923081cb7b625354a40357f8fc9ad5',
    'e8025e096784afc57dc1c435af4b7f47a4cc79cdc3acf38dc81107d00f41a0c7',
    '8f236033368821a2e57c76fc5926f937dd9f0e2c33ac1ca1d623ff18d54b9fad',
    '7900ac87604599ec7df47ffb163477f7737bf80021740e0afcd21a853c913392',
    'd16367fe47a5300e202f964f942824f55c9e3f8cf3859c5ab319641eb7dd016c',
    'bd422fcf448f3866a661ca11c7293e96201c0c0a9a393e8cb88122f0b901b085',
    'eecb76da7a9b514bc0704737140d1c55b1a092fd3a22b110f98ccdddc6c98cdf',
    'f9dc889e9ecc4b632189973f1f79bb9b2874abc72d1acb8118512263c83e8a2f',
    '48ef45726e6564e3afd3cc18da168f5f7d88488d00ed1298e5f339cd44340c15',
    'b3b03e169d36d5b26467ec49c01681f0fd42cea6350a6a8f70b05b961c357dad',
    'f01bdebf519d220aaa281c588a99aa5fd5bf5cc7afce9f65c8f73686ed6cd7bf',
    'f0e71c3426635265f694be8f44be83f8d18daebda3bc9f64017b796acbb9c1b4',
    '55164614d6da27f852599c8dba6914943ae990a821142e8b1131a3a2b5a0c4e3',
    '2426a7a195d92e132745815ef0d71bd669d80a4937c74bd376870338e7de51a0',
    '56b49d8301f79edc48676b5d58a64f4981416685a0d1707196a0b8bc291ecbb1',
    'ebd65dc21f03996f8805207df1bb2cad70d4704d8dbd70069543d70cdf59ceae',
    'c5d692cbf6ea833cd5dc32a512ebc8f45665a24bfedeef5c54d6ef5a7c373b6d',
    '48a633fa08fa869e3fae2862df1cdb01a868c102ea6b8f631aab310fd5b942da'
  ],
  'app/page.tsx': [
    '446f65b6b25ed3bdd0c8a3eed067a956abbddea15d5421b0b226faacf2bee99c',
    '42fa48b821076202fd6d76624a81fe6c2f3fde5d4baa42e099144697563c221e',
    '944531e5e7875d1ab4d36c0173b7fa1c79ffcd60d7b5414ec16203de1636de0e',
    '2f1b9fc036eb613f98aa099140c5f63a27736efe202b177b955b75fbe16c398c',
    '54dc25203edd2a991a388345e2bf9ce81a37978fa4f57bc7983429d456d5552d',
    '48d156c80a8e1c1775044f66a8a038a23073cf5ef8df4831b884cfbb9a5d9800',
    '4ed3ef2cd9f1e68a3c4e932217f9114bd8b472dc28eb48305e3ccc7d5f0601e2',
    'd0f97087e5b183cfe43a8a1309d1ebd76839bdd270bf7c2c24bb8295bfa50375',
    'ab4ba25ec41426a7a9c1e7ea417c73cc16b170f82ea4b1e1e3f9b3564034fdd3',
    '1f3d8c45f16cf612933fe9d041dfe7c90ad19037c4159535e4550f4c81aea038',
    'b56e47af42000225b759fe4a869db133aa0472c84760fcadd578ef8a263788fd',
    'd07322b264d2a9d0856bd022da656849cc815d5ffc483bafc90a8111a141f250',
    '23adf09bbfc5e21be4be4759f3f2dc124a1cd71c89e4cb92453456f3e93789be',
    '755448ccd1dca3fb638ca8600ee9c5584c4cef96d2aaa35244ff2e4bcd6fd4aa',
    'feea4e27c2593b84083bd247a02fd51220c875413056c280887d660d50c0d58b',
    '014e6dd656ab5f5251dfa75b3819a74827e680a46ec2bc138c516e96804f4a62',
    '1f313c20e281497db08cd62f4eec33e6674e0d566c56c4771bed700ac6bee402',
    '87689d028c6301b6061838ab14bf4f6860c5cfe20ff9de5a523132c689afde7e',
    'e3109d7d78a9e6481c17c12ed37125d60b54efed8b5ddbc97fdea9d997137df4',
    'ad0c1cd7298ea52e62dc7aeeec3a44ab0a509b796645f3ecb0e95679fa83ae9d',
    '0d3374c92bc499f4ef84198c1386fc921d7602b90c6b54d44af233a9f9215084',
    '3b30671a23a60500f9080987bd7c0a2c1c38795d899574ba0d2293587a26d931',
    'fb8e6d9e6fec47d5dbec82ed22d9bb852b4d0825ce5e7050a90212a9374fa48f'
  ],
  'app/staff/[id]/page.tsx': [
    '0d639ec0b86f93f7e9ef9df78ca6b83c97e5af284659d73ba7131b30c88f76b3',
    'b70fcf5e9b5fb9964f0b00c3977d54f3a0151012633d11d01a2f5e366925b159',
    '376c083320e1e0fa80c3395e0f5b5daec8607405e00130c5e14a4bb00c5bb30d',
    '529ef17355848588a7056e002e3d6faaca545b87c492648f27dd00764e9156d8',
    '7f51bec206431a771f7afb0649df3ee8a5111ede524151566b9242cf7b68594c',
    'd81a2cb1ff526a95cbd752f6521e3d4565189571d7b3713baabcaf01f13d662a',
    '65d0dd140c5c39f0ea70b08f47527d4a1b03b976348d33ed9266c20e53dad18a',
    'fa46951e71d12335853adb62be8c2fe37a87cc90344836cdc6751b100c2300b3',
    '477831aeac783ca30ed24a7b067e1dfd24f5d3bbee478a182490754a572923db',
    '12f7046cc08cb36f555fc2c2e0b1bc88fe80e62fe60f624eb3b15bbe1d32f48b',
    '2ea85b71eccc3c103d0e48b406bc72f45997d6996406533a4bc8611b238f9bbf',
    'c8b73f0b88fdad3a1e9ae73d162dcd752926d52eea2ccb771cb8376b1d53c88c',
    '78a3ad62ee3b7027ed3a7749836cd54ae336303b85024ef2d5a520d4bcdfa377',
    'dafd5110a9558de13c0908e66d1fe90a33d71b1ab00bcbbcb04ad8daef445c5d',
    'dce3c8917e3911f6944f8fb6eb86de810f71ceb1fb0085d08bf6404bc2ee1317',
    'c759ef79006add45254681f19c2c6aa3779acfd11d86b179bc5d647707aa2cbc',
    '8614f498087c7ebc3b11164fb6a0c1b7cce57c409aad3ea7cd414ba778fd3b1a',
    '28cd757181f6a098d2d067b43c350b2701f2fb1bed5b8352a05e6122c1cb4394',
    'dc0be5ac3f44d59b9d769e63429968d71c94644424fe18212205a6f0a8164ee5',
    'b59c45afe55e17b130c790aa5addfdf50da1e1e90f874d1abbe9ca35d585d54c',
    'a88607526f9cf8c055acf7c6b57cce82a055efc889978e879fa3e0fb41098cf0',
    '5c6a21fd1ee49a5663d28308b979c59c42df3c6423b53dfbf2920519d61962e6',
    '74d231c05d1bbd00193a43e0c0086ea9273a50da66a43f8415f7d56c89dd48c2',
    '26bb27bb17aaa4cb27bc43544d623c334ee2c03a1168ed0ec9773e8e5e305330'
  ],
  'lib/file-upload.ts': [
    'a1bb9dbe796e7ad915ba4d3e80eed1ac53a8db1b8e0ddb78464126adc42797fe',
    '1eb1b305243426a441ae29b6f5f0c71f67f66461de29a15ba74924021b41c890',
    'd8ac7688c3af1359319c9bc2067222149ff8beb5fca05146d6fb30734a9d700b',
    '0a37014950b3938c2000b6cbb411cf5addd1f7cdf21554ec497207d224d19259',
    '85aca44e262310779dcb0ec94dacc0b299ba51591eb1e16e202219a4a66191f4',
    '61c1260f55adb8f3563b096e312888efdb22f54cbf2226e18b60a8caf6ed85e3',
    '8d0410494e44c85932bda86e4181ce1c273194f87ed3458f08f9f0860456cf77',
    '47d4b1606e8555cebd32e186e9f8bc0095462dd342c3e4507cbd199199873bff',
    '32663c8cd274b9b26953001fc46587d77a572d9b38e11814e59fbd934bfb7982',
    '699652eb467a2882789e1acd8f784aa8cb83bd64264ac62fd59dae9fde6649a1',
    'bc4e7cf02a6f5ee838ea209460f9e137dc15bc03bf30438b88efef63c98d6dfc',
    'f5fafbca152bd92233dc01619801a7c3c1976e12bec0d3fc5b66b074b3a46587',
    '8854638999f795ebc1bf58fdbb59585c3f860c04df24ea0205d881326f7119b2',
    'bbe87af588f62ab293879fcd6e8dad5e5048d769223437d4de4242c580ef2ab2',
    '724b7b8741c5dad7848c674f115871d0c8ffa0db248b9486dd7f8ccef15e26f4',
    '294ec8ab03c8cfac5ea5dfb60a4cdbc53b4593ca6b075f12789aa427b3477863',
    '77cd6cae412872e7cea96e0cfbe6ab680085752d0b0cb42299b8fef4a945bd84',
    'fef8ba0f8f0f5348a0debf66a15becc9e17cbc463af87ce155adfec01f4aa401',
    '52af6b554cdd358c19cf192c85c2e1afa7396f069cc844b6941074a3cbda0e31',
    '10fd2df2d214ba7433d39f441f313a4ec031c4b0e923cd2a60c4d0d5636c8011',
    '2749286085f0317bffb7c208683bbf8996613b29b5e7e71ed333fb02ab7a8b25',
    '6c4238ab437e3aa211cce711aa868990312f7f648c2f8faa297c9b625a0cc52a',
    'cfe6cf6499e57a12d2d1656ed74fbecc1582a8db4f038d55e709ddc6ded7e6f5',
    '1a347bdc3ddd94cf0d88a2fdb0d73f95e0392c6133852bad7b197c80ddf8870b',
    'bed50314fa112a2cb083c381985ebecc6cc5e2072455606f1848895f64de4cf8',
    '8f852b1676407d5ed449ea5b5611848d3d7263cb82a698da034c8ee61b5cc60c'
  ],
  'lib/intake-rate-limit.ts': [
    '54d6af68e6b6b771cd8067432682cbf8298e4ba27f10012a1fd2ba100a1842e3',
    '5cc49eda79d69bf29a7cd289939fd0f9c6bde0d464030fd615210cb816fc636e',
    '9bb37c157bef2eff5e0727c7b6a9f8ef3b72af3afdfa32dc966190f516918fe4',
    'a15d21b1766da20ce95a7a0d18d9b681c36aa5dfd0f9b402e315ec839618a8c7',
    'b0ffaadcc8c1efd36b2bdaec1b1825ff40bcc62e5ecacd85a1ac857075864cad',
    '3c1c1e7b57e0b466a5639645b66152d35be1d920272c82d73d3705c4897e9fc4',
    '72dd8c22eedd1dc5d19d68f23d935c8663ecc39a31ecba736e732b4faa036896',
    '186c429d253ae2d8263b47994bb784e1101aae93b50f0a7f340542ed0379081d',
    'a8ac309b0c2a09750c5e0020e04e8054d3a4cc0aba1f3ef1a5f2caf1e251683e',
    '50f96fe164897fd8648b12b43a9282a20fee169db1c9110eba86417bcdb63f19',
    '79dcca558f4cb8399f72c59140e75f9245424d33955a029451511216cb3f9812',
    'aeef3cba47fc365fde2fe37a1031e4a6777f1602fab99645b7c808623abde6c5',
    '3dd3e66d1bc1c672f34d346bf93b0f804de9b8bad12339ba87bfa29ca893b007',
    '061a15c0e81c3b734f2df7b771cbb20dcce69bd9429ed352e0921e7f303a83af',
    'b2f73b3feb921d4b5fc0a2ba64201953ef8b6f59ad79b8d48904c6df7028d27e',
    'b268c0688fbfc39a199efcd7a43898f8a4e6e318356d58f0f4a9f1610ba2b4d6',
    'd7989121527e3698d5de380af4fad080820390e0ca9dabc899225689d5eba689',
    'bd01b6d04e0232aafd8dfe04fdcd990aaad111376f15ad70f61073f5f19603e2',
    '1a0e47b9ca978755abfef91be96af69f5c02e38d6fec47e9826b8b1cc43bde45',
    '88bb60dd96ef85025b60acf6a34a458a61ad90f1e6a42d5afda24f09a28f861f',
    '39dd280f9b4424d72cd5d286ba95c676a52fdae5973076ff6dd40b670c83140b',
    '2f7e4aceee3c252cda8042eab22bab9964cde651c8f35c2154deabe6d2efde99',
    '6987889f731419c6fd76a78ac5f0d125c0530054c4e0042382192b2f8a522966',
    '172ba4417be778d56cc55f20dbfa922c64f8f27e2bc8b7a6eb9ef72b225c7f56',
    '5180eb301405a1703372f14b9736e319a12511e527de05205f2f00bf8a050ed5'
  ],
  'lib/filemaker-intake-adapter.ts': [
    '4de0263a6ae7df37f3e153f410682fcef33bcd638023a4ffc04b2e26059b0a11',
    'e3866a29487e4d6ba59d2f38a2b864e68978d4c20b627274c4710a752b79713e',
    '7a57346ab2ecd2a30ceb85531a1860f9ad83076ac42e4c0e70ba44d467f78158',
    'a5c95ddcc70347553c593c77b11d9b93f2277b53b3fc0d0019441c88da649319',
    '3451f08a19dc0b0ebd95da694888398362c3988d113af69abffd22055cfff818',
    'dd73efd12f852fd9cd089d99248acf205116931dd6227ccc0b5df7949c5eb929',
    'f0e8d3cc6990078b40b73e9a08ebcdf30fc1bcddf262a6effbb9655c55719907',
    'dd7cbd3a751abbee306a150f565ebff14fc6b0905db9eeda849271641ed47a86',
    'c17a744a1530c353f0bda7f4618d27d0dc991a6c0ae7a92ff63118074d5d9a8a',
    '4b23c3ef8dd12153039756adf3a576de530dd34afc3ad2554837bec990bf7dae',
    '971da8c863de3b5ec3893a044a7bc2aa39d7b2051f3faaa454d4e0bf6056d19d',
    '8e5c61a9a17a388d617aa39bc763cd5eebdef670acd38ed98f93f8b80928b3a4',
    '4193637151d907fc637a6bf3bf61cdcde40859dfaf53147fd9e1fbc0418431c9',
    '0b22d231e6550062238e7b37d6cd42dbc18bd6ca723e81ead04f0ea7eef5c02b',
    '12eba879a23d781ee0d3743d75c35b4f50d812edf0a9ba387b4c5d6fb7349093',
    'bb80c54ba2833e8e7f4d892128fa2f712f73c8291d9086dba05b44c3a4534732',
    '88b42044c09712a4f3a61895ca4ad1cd4bc0c3955601fc1da0e868c15dc4d96e',
    '8007654ea105f8572073c7d138b08d3f8167aa4a707ff04d87a028e6b9a35b01',
    'a1c1c87303b99cddb1761cafe192ea0d38b87a200953686e2156cc6f988ffba9',
    '0495deb3f5dd0a758304fc1a758f509871c5915cdb1ffb4f5f664f56a97804b8'
  ],
  'lib/intake-registry.ts': [
    'a39a85cacbe33b9c2d0eb8abfbe0b0994d5aca6767c015a3d7593f2cfe0dbe6f',
    '46d057fe955f0485114d21bcbbe3996fa464b25bd6d2251f55c09de792cbc101',
    '27f710fe254ab5dbcf4b9235e0312753d63e571c27ef1f5d933c88fcc5cee302',
    'd1c9ff4c1ec7881d2a090c5396acf8c6c9a1b0bc9f86b3b3463373e7f4de2c92',
    '2c9e9eeccdc8f80dc7381deb6ba0923548dc3f81ade93bb5cda74a25b826d6af',
    'fc4b81cf4bb4b257d210b867a0367dc84d440dab83f6dc1b7a019ba6aa9f70a8',
    '579721e67ffc0c95f3b827b4feb11dab788dcc1d4d88fdcf9c33e55c5377c67c',
    '0b1321bfcb20c7f8f986b155dcf5761537c5d3bf95e597709701b059a2e022be',
    '5ef23ec4c1d9a8ba9cb8c09c9167b084523ebd2abca78641914bd0a0e9166b33',
    'de574525d93560d3970818392721997ed987b061de3d7c7b051d6456dc0183d0',
    '28f3fadeb7011928714704bc8eab07638d8f0df67eb862750858bec552f6420e',
    '11e43de54a883fd977e711ce4f5224e7f7e08402dcd9a7d0b6c1ec19c3819319',
    '85b3e288c61c4b1be2b36649a3bc7ff3e2ff36e6216b520a1877c59be2231d53',
    '92d5851b36904995c6e355a6cbd3ca1def1ba468ea3da4b787f8b9f6fc3a57b9',
    '8913fd38defc38f9f7679e202ec3efd60519fcdc2bfa4b65d36339218f964a36',
    '39b5571820d2d5d7c582d34f2226c259d1ddd30fb724c2e25709a19a4c3e930f',
    'cd6ad354a44df07b78197e44d7dcc4da53995ac7b3a3fb35b0b1987a89d92c7e',
    '4337923c8cb3353729a0561d95c3f682b39b0b5acae0b85b178577b6d0d227fb',
    '8efef60260bf498145fe2c036c97a081576125d02c03722ac29078b00e7259c5',
    'aeca374aaf0559d1b31d1a265a65f1c7e8c36ef72df52f589791a3b4a4bc1a67',
    '6f03bb3b0b342d1c963098daaa974a185d3baadcadadd03fecb50ac90eda830c',
    '3be23008db9e464e7154b09dae273c49273d50337c293e375ac1447e3d769652',
    '1808cc37c249e91a37d9c4b21ae2c4121d6e62b868b41631e546342775ee0ba3'
  ],
  'lib/portal-source.ts': [
    '4d8e2e35d0b57d928bce4473a78a89a6ce8e3fdf7302f6a4c0129bae9c8ce40b',
    'e895eabc4b3a52055c6915df300ce83a5b95e07c0ef7182c2d4881d31e0128f7',
    '2034e5dbb0a78d90e54a3b3599f6ddd5ee0a57f37ba99e39a820fad65be65723',
    'e2809932460b4ffce5f2f050818b45d5b88fd2193aff796f9d853802a70e4d7e',
    'c0ad9e102125de1e5556fd39d979c56a9e3e3f5c2ae42faeb099af80ca25e2b7',
    'a043ec159d865210bc9f515286c1229b480a3c6bd8b34037afd1da36c1918eb3',
    'b53b2f708442d2848661148494b7c79c2958e93427c0de2aa516cae5b2e4d610',
    'f57b9c8a5144e2eb51d9cbb91f19aa53643c4addf84bdfb066a47b4298744de2',
    '81b81b55b9bea560dc64effd95ced986f91804170e5852f0e7abe981a242e730',
    '33be7c61d5446459a15ff7f7408f957841b5b9c2bf6e90e3b982dc78b8ff1ba3',
    'a9aef2e7afca54013d7d8e75bd4721611f353b18492d4828b44944d476efa54f',
    '03d23210bebf0cb3ab6b76d9d6af8c781d003d7dff8f97124f4619e607656793',
    '2b98a0d84fa780fd5a19e8e085f988496ddf2c5e51254cf1f1615f4b254d543e',
    '872b5943cb7e77d85f28931429fed566c09a2010327095d3bb559bffde270e66',
    '026aa2ee9229ad677b82f5ce2b588c5b18d3a4ebe0f3cb54fae09fa88d7b1acd',
    'f9d94742ff07437bf5c8ff19cf93508d8ce1313732ebbc6d2b8f55abcaa88fc4',
    'd57eacbacff6d7373a5f87c3f9b75be39e1cbccdba8e2e09196402f640cdf85c',
    '3e7a773a54d3ed4c70e31e26c6f434a8b69ddecb3920c84003582993357189ac',
    'bf53b8e92bbacf98f582cc7845314e1b9f460eeb7dfd87efaf27a920e477bd0d',
    'ab43c8a511394ecad58d23227b3f481d03d4e5d9bc4f7c78f80d8c410a128d80',
    '31f81076973ff3d72eca3b14419b48f9311e671d9981ca798002266b4fb54c84',
    '0214eb1f3964fc88bdfc8f7c2926450565d9afed61761e5e96c3895214bd2894',
    'b21a92039e5bd52a1d2daf2abbefaade79a67ca5c42f6bcd3e9ecedfdaacab48',
    '6019d7a36269b6e28b24ce4c684ff8160185626a455335d43f031c764baa28c4'
  ],
  'lib/portal-views.ts': [
    '3e3fe8da58d8618f505c4c87d75fb7d48d3ad86fc4810b91d96946de9806b00b',
    'f9dbc0c53154cdcb9ebeef726bd7b93dfe4aeea903db4e2d4a157f67eaf9f32b',
    '49575059c8af2d5b1a4a9d42afefdddd36f6ea552f1c36752c81f14247431941',
    '70beba25c9a463e4a86cbb532703766370896f5bb0ef9c9d6e965baa86564e48',
    '3e4b272b266c43fd6de4b2604c8d54928cc2dbd17d0bb3d15d380994d56b6fdc',
    'd438e968eed966a5607b39c416a4df70eb91dbf08a0a860db4c2fbaebe326e71',
    'f0a280fffe9d0aca0f0b5b06e3ada01062156f3b72ad60fb4856118e2e9c512b',
    '1a76ce4c8218484ec6b4fad954a49c7ba2951a5810a1d7053165a3f29a001e46',
    '07bca89db044a1186675ac3ee263ca0b49c150a0adfbff5a88fb36907924822d',
    '6271ba1f70e03dfc35eb312993a59955d8e1dfc6dfbac167c558c046ed3edf60',
    'd75334a0bcab48428116f95b82e828926fcc4e839dd872d7e9b54357bfb83afc',
    'f04fdb84e447d273c34cac073304369bb88ee9032f1a30922b6b91057a5ca826',
    '061173d12a10c799d4552007c14f82a03dcd61ec702b250119f724da2772f6d3',
    'f2e0de12fac77379bab27c61d5061c3f2705833f79b7555d3fdca2c20f63a4c4',
    'c741007765680a4ebec3f46103d7db5de53377639526c297506c80c90ed871ee',
    '574ebeacc66f8a43fa0b3cc60ada653698e512d77f8b2c4cc3df698446889624',
    '6f0a07b49b76e3294ae85e0343a8cb48d0daeeb5f5a3ce2b5f8bde58e99ce3da',
    'bf4cdc2e34d581d425ad6c8db4174f27379db156e045ada1b71e8ee3ccffa936',
    '0d1e1336358c6966c829d0b88a879d4e375f9ae676f872b0bf297946b3134923',
    'aa04bc391317c5393ddd0adf5f43155c43da93ba6039454bfc745fe19f49ee32',
    '2edd2fc2617d62b99499c04c84e1a4fd328910c57ae956e5ed334ceddd09965f',
    'd0570bd69b81fe332361dc324da46a7f155860b499ca4a15dc41c1c0d6aa8eb3',
    'a8e466fa50c54c4cd64fc7156a1775b6a12d2f651b7d6c14777aeb6c5db6c8c4'
  ],
  'app/portal/[id]/page.tsx': [
    '8472bdbe04b1bc9fd750cf35886c53ebe4e9f2dd794b6c15abf86a5b2d735a36',
    'afc9757bd91bb0eb0833fd35be28d8e18f0eab0d678d606916f71f1509a85dd5',
    'c6a0f2f51a407f76848a2fc22be62c04156bf90d1ed389484b9b3d32fd92d604',
    '2ff7378bb7bb9f5e8ce591a782296698b44474c602be504f6f41442a2e784124',
    '5e07d057c982731af094276f2a7ba8895a6591ecc4cbf7838d0880bb3c0431aa',
    '36cdb29e4e087fbe1b2a34c6aa25b429ecbcd04abbb923e05ae82ef238529e82',
    '9afef8c11973fff17c588a7c4cfe12b46b3b3c1005a757046f34b63dc52d6c88',
    '77647503d4c63414fe6dc749699c674e7bfc71fae006de20e46b0c622532f836',
    'c153d2958d5fb65f14dc1435bd7cfd9cc5a3cdcc0c41e3f39aaac405019671c4',
    '8d3718d52c703aa1e2e14fe7fa0a2ac11efc41856848a7f56a5521f395d3fdc2',
    '3ea62989aba94b84a594882f24954d705e86583707381eaba7b8121ea0e81548',
    '746169768dea12b45478b0da6bddb6d9abaa523c49b36364bf495fdd7ab9d01f',
    '3b420bea18d5767429202f5f3b2beeac596ad3ef249c5bb7705991666bd62a4f',
    '32c9de67db0d011949223989b8eeb9c18bd6cc8d49b213abc33c9bfd4ff92e3c',
    '1caf91433c369190aa8c80bbcb0d952f8717a158a9490f6b3be5d56423e108ea',
    '3dc845fab8bf88473fabf586a17fca540df86d82ba068347c5280abd25f5affc',
    '565e82c198d9c28076dfa7c1dd1a60042aa0525ce5af91448ee8e158a2a13efe',
    'd513447a99387b466294f0e3ae193df6a40b5f3c074d18773ae8270a9def5f3a',
    '1098450670ff766a6dc709c1d392ca1692e4fcef03b5a689479bcb25aa0425e4',
    '31385cf5ae1a6bc2d996fda881ac453721ba09150e03b56cbe49948aa2bbf1ee',
    'd98655d9b3c4db3c7e12f2fb0a81f56d04899dcbdead5df66a064756a7885e8f',
    '412e9e5563511aa134ee848e57e12a635349aa7271abb9f89a6beb58d34afa5b'
  ],
  'app/portal/[id]/record/[recordId]/page.tsx': [
    'fe3536ae1ec8d0c52900b5f3a72282c624971fb4764ede00e4d6ac8f26eccc46',
    '6f8e733dd300dae42e3edfc10c77c23f1392014f0e72f5991f562a88159afeb8',
    '3d24a37d69d75ec09cc6a3e053f2b85a670b700f775db7b6f473f00077e1e1d3',
    '19e20c8ea392560e6fe731b8783613b05fbd98f5c6727c2d97fea93b5232eb53',
    'b4c12fae217e544127810e9cb33b0aca2463dd6920b9f006c54592d249e570ad',
    '6db47838ff51c288b3814aaa3a71a3d9fd88a111d70276943ab68409a4fd089d',
    '773cd98ac78267d907b8080aa8308284bd3a62ee43f946505ca48309c39233ad',
    'ad99912908597ca1e7f262b64b19f673f64913f5526316f2f68328c450105f2b',
    '0ae3723741a97b168b1bfb3536e915e0cf1da57543a3fe13249fb3d54841ebee',
    '9de9d7706851632f4d5d506987e489c1a30d4692046071d5ad047b71bd334951',
    '9a9280d2833e1e85460d0e136945b35b1a9aedf1266daafb97991abf40cfcaab',
    'e16c257dc5c5f8202ba67f73ad21751c1735077a51166bcbefa11576919134d3',
    '758ea46561102755d1d6ab7196fde2a0ae412ecf4b75365325d4e23e1257dbd8',
    '1d3a812ea942f391d932ef912fa467f92809e2f1af73b5ca3309a9f3162b816e',
    '6a340cc9e6120467c7b8b2fb8c4f3aee33a8a001266f3606f393bfd56b50d756',
    '5f2194987613ae800c6beadaaf181dbdd60e67b5ff319b241188db9d9e4b0387',
    'c0ef8dba22ea58315dfe1492afb57a7b2ee9e5326ce99db49949aaf5e36ea906',
    '3917cdfc5f9c828eedcba14dbe3bdbbf55800ea24cc4323f9077c5333e6646d0',
    '4d1c945debbd6c788640fa0cced1a5cc3fc0915276b3a052f6e3f5dfb83e9396',
    '46e7eab7f750be9e8110fc6effe03a79984457e4df2571aa46a5f1db83ae3e73',
    '398c6b4ff79b79b510100caf1f81304d7468613723b1294ad94ea5a65deed425'
  ],
  'lib/portal-style.ts': [
    '4a46a28a49e11d37373089d640a4628b7b2d0406f1bd6652c6c86ef3d8ea16a9',
    'a7d816cab7bec571d389cfd698942ed8cee38596667a934e35198116e44711e5',
    '66001e407363abca4f10406a4fd509182a33660393830a52ac842fdc09002061',
    '141a9c0112064852db57822258080cc845c49d66a9f679704b2b1b24df307b75',
    '397f980f8d7d3118b0f1a9485f63b3bce80009ee34b0b5c29a2930dfd74d3222',
    '37bf6d1d34fdb311eda9f1af2519032587216c2b4f8f56aa3d45e3f3ef5348cc',
    '4c8d6579f7b902efdc4d5fbe2c38f28056b394ede0a9cfa0a6543e512e12e8fa',
    'e7cbade73e4d00a5874073e0f3fa1c7f9b1ded7c6248c991e371e42801c24b86',
    'be80954c43ccf3663b5b19c07c916d1f01acdcf3b2a8579f6ef67e574548663b',
    '7e411ef2151f2513d839632f3a9b4d37c72bca8140dfdee2669a31bbcc1fb431'
  ],
  'lib/mail.ts': [
    '99e0734cff06be06a65f7596a57ae4266c20209b5d7b7d6de7b8b1428b77cb33',
    '3ef599dd5cd3fa12e6aeff2cff60f879f6c53599976c0774d392a55ce39813ec',
    'a057293cfefd9dd29c6eed22b754ce2d800a3f3010392250d50a11f8282cb037',
    '3864c1b3761c13d0564516ae882999cb7c45c74136a3b28d95571fda81db33ba',
    'dea7d3615fe3476758b2d5cdf85be7249a9f3ede16298a45484372a89455d9ec',
    '4914db9255b66edfabb90c5302ea1a08ac27760a082d79e59e3b1c4911c5232e',
    '1a4754ec5cabd22710f840ecd62f646d76b8a8e6efbe9a7128d6c4b25bbf96c2',
    'd163d1991d0621c4275712f91f187b703ed6ca7efb65d0fb074cf154787106c5',
    '00990a14c06e663b0907d15c0e409eaece9007d65432b610fe1e5861fa8f588f'
  ],
  'app/api/portal/[id]/record/[recordId]/route.ts': [
    '3543c5f5877fa71efe3508f4a7292bad38806e65fca34da658d9f1c9e8402bbf',
    'b8412b12b7e37edb4e9dd8acde0ab22c6aad1e98d052f908612f82646aef474d'
  ],
  'app/api/portal/[id]/route.ts': [
    'e2e122a59dd7c31a46dadfcfa55be4fd1ba299b7f9457185634bd747f3682e88',
    '75782a30c4c96a75e19a21782229e906a1c56d672b1148e023233c455ea06967'
  ],
  'app/api/portal/[id]/sign-in/route.ts': [
    '673cfd490745067285dff6fd37a6f0f8a7d4535b2c072bbe395bc3bdd9673145',
    'f7b3115dc11599e589763d4e1a2afbf7ced48b05485c6886c124b9c5beaf2e75',
    '9e65bcdaf118d80b28bbfda28633a88e57b6554f97f716fc12ab5512c527866d',
    '779b9a2c1d9dddcce0629b8dc19f758de34fa99e7d6a124805a8a07953f4c867'
  ],
  'app/portal/[id]/customer-sign-in.tsx': [
    '5ac80bf71d4e01ab6bac8b8498db2b79aabb7c5dbe67658502bdf56bba3aa9e3',
    'e6d2ceddb571e4fd0a1ead202da8b324ba3e3b2c34a97a1f9647d5c1971f8d75',
    '9f04ffde5dd80a36ae0f59ddf327727b3658e841c93dc9ae9f9a238b8a525b70'
  ],
  'lib/customer-session.ts': [
    '708247c0deb632c0c1a60d55ead3810de305ca6969fbbd6f744cd4cddd193050',
    'e31de2c67bcd094d3290fe9cd4ab40db9338d990a8a7ed1cd185f32e23acb04f',
    '6f4dad63e809f3e290f699f528e9c5755263011ca27fe911e43eeccea9fdef83',
    '3296b29f96aa7b4e6b9ed246a55c7d8728a90c16a09aa12166a786eb87924643'
  ],
  'app/api/staff/[id]/signature/route.ts': [
    'f91b9e8df8a883d9df53e86e16053cda46071df7ea2d94708c68fc23d2b111b7',
    '259ae28e2557cf9f2a676708e812e445e497ae7f12470704cb1fb2e8ee32de2f',
    'a5c3c628ad1802b232b3f3c0a1cd70b5478c61a41b38fd6af26428d3fc38db7f'
  ],
  'app/intake/[id]/signature-field.tsx': [
    '766381afac69c846fd83f35e3c30f3137c1e06dc523af9476e89b3b74a3d68e7',
    '6f64566fd00127c2ded0997227abb551aa31dbef0e6295da8e1c0915837081a6',
    'b54632c1c275962145bbaaafb731c3a69b599e29642461867473573b864e2a79',
    'dad42f69c1683ce0c3cb35445297c1f97aefd0f3f7ddff444dd43cb2b7ef747b',
    '13d18e918cad96b3a008b060d324cf9cc2ac9b1a3b895d69b230c609ff74ed7a'
  ]
};
/** Known generated shared sources (including generated package.json). Keep prior identities when updating. */
export const SHIPPED_SHARED_HASHES: Record<string, string[]> = {
  'src/staff-timeline.ts': [
    'a658475f8336b7cf4371fccf963db046a68d98905e14e5cdc68abd736bbd65b8',
    'd642828a8b5926679a6bc7fe621ae79d2689677ab7a33b02733736285d6abe44',
    'e7a5b1622c266f96e7d1ec58fbe6e509fc4eb3b1afe00b2e84b1b00bfaebb499'
  ],
  'src/staff-workspaces.ts': ['2f3a102a1d305c5c9a4ec19a412f3c417b71a093e068884d90feecd8a8e6502f'],
  'src/staff-dashboard.ts': [
    '327d1cca9ded34b0619d68886e73aae2cbc3770c49d1699d112235ac8ccd2cc9',
    'f8940ce92582df427cc03d1b06fd91f407d10d90cd3719bfc0958898910ca090'
  ],
  'src/contacts-example.ts': [
    '2d7c1dc9951a8bd16bffa6a7d198bac0c6b25d84b71e4243fa06b355ac87cdae',
    '061f6ca54dac1d41256d19fa1b6cef6d58d3bf612ee59238bfa5a844f2f8cfc4'
  ],
  'src/intake-starters.ts': [
    '1f7bccc0f7dfb6025cc82e44dc86ea5e0a83e660116d09960c93e762fe653b2a',
    'bc6791710fae65a0ba5ea6429db6cc8780cc5d8766f6adf048916823eefc037d',
    '2a464f2ed137dcdc677214245e29d64626e327aa94ea2ab62fec13a325167af2',
    'fbde56291fa2e796e3232feb4d0a9945e948d7340d72075a83a6c1fb3ba8cb0a',
    '9ca1278bce4d99f3a1f10eb5ce6e88b49a4cf50eddafff1f8fa673a1d8f9d4a2',
    '04c00e56f83dff13542a9ec88b74f219363154adc74dc198698311f5bf328d7d',
    'd666e0fd60fe3a10143c604d72107bf5eccd07ad9356360f6be951b7ba7b1dcb',
    '702f0377dd9851aa29e420aed68e6ecd34364091441dc4bdc510944acc5fd849',
    '656cc4053a32a4a38c8322dba58ca98533dca366ac043feb925e4a76d6ca6a2f',
    '875d05711366d58fa02a3702a64969a2ce7d7702960d46f7adcbd510a987eafb',
    '4d59adfa156debd002cdf453921c3dc23c40aafaaadfebbe0ce47f47c32a88c1'
  ],
  'src/field-order.ts': [
    '2c1a5d992d4daf838e2d13c43b1939043a4163eb13af4eae0cbddf6ad27ec966',
    '3b60a97a6b9b023be8d7e3d86d4c7cc0125e3f6bd9bde2db8ca7706b063e6bfa'
  ],
  'src/layout-schema.ts': [
    'fb66bc381c8c9a58225dd554aa3f2e848457370c7d8f791af752eef55e5d983b',
    'e7f4b45780facf95f8250a74b4e60afd27c5af455ee015e879fa062e69f0d63b',
    '5f19d99380319c6c1e1352730784559dbb23ba03da792bcdf9fc7118be024129',
    '1a1f837967649e78baa192dc0d735e026a1349080d7dfe9000e4aa8d8aa044cd',
    'cb6a8e7c5c79fdde431b3e004fb1ae4897ce7a481712370ed545ff5d36ec9a38',
    '66c5e217721f06f8a2d6e94904edcc0c921666373f47e733e90eea3b474173dc'
  ],
  'src/ui-renderer.tsx': [
    '485d4b2022d64ac21ebcd36c58f57792e36b448a7fec9b9a6a2eeb1373a522ab',
    'dea92786b52f47ddbd02a1f0b4f34c73155303a9725e06cbcf2a3ade8301e0c7',
    '72926b784cc27a5d5046b448797b25b80a30f1af8fe12d70ef2d8061b2746728',
    '083c1a277145bbe9b08e36f5020322dd95d32766ac6c7ae8730a2e392594f082',
    'ce2223340e0dd67a0b74e8fe0604d5cbd7f73011728442df09c8566afbf3780a',
    '9d1998bddce48ddcb138c3d606a30091db89e8c30d5688ed641bbf91de1fded2',
    'd261d2c2e95c8414dfa402f90a3169ee4623c0e5dc0281cef7c393229427f230',
    'b22bc542cad58058be38eea520684a5e52c5d457b196cfb426123f4bd274cccf',
    'f95fe0fdf2e60fb0afb59e2a742f59e4afe3f97c6398cc881f3b4ffc33c64f2b',
    '5ae59b0d1b54b896a644bc055d11604ea3967bce49c00640a170b13ed2a9e9b0',
    '0c15139311f829a509e12fac8f1ff9d1b850c2e1bf9543ff0ee241b3d4354c8f'
  ],
  'src/field-standards.ts': [
    'dbd9dcbac9791a895962a977c37a3f3602729f0903c8ccbda05f40fc873421cf',
    '94b0eadb1666dce9e7f98ae43effde612dbab49cbdccfa80cf819de80dbb7547',
    '3ff4a3d7ae593c0edc13ccd41007f7a56d9bba620bbebaf26f960068c487ad82',
    'afd81a07b641a620894238a0383c1fca55f265b5e0484ebd6d1ab644aa343a5e',
    'e5ac70259470aea19e72065ed9150f8802e998a5f01e75231941c6b75aed7bfd',
    '6778e726e0ca9e1351bf9df86c4ad2dd60e7ea38d3c4cb8598475bdc35fc57af'
  ],
  'src/record-edit.ts': [
    '6f3b044bb3fbbbc00f80ce85761d2c8f02daa874ad62e310c7ba6e5c7b12132c',
    '8ec99479832ae7f19bd3d34027a014e02db6ebeb2b05d20f29685ab6a04639d3',
    'b44afc69a6766e1bbc06ed12f46ad8402075454505eb04a0fb077b71d3e87e51',
    '7d1308d3c1e015448c4f420ca9549cad84d3b8247b65f16d7f78f7b8376f9c44',
    'a19ca01072fa6c0309fcf077c7801f024b307cd4ee918c7cc796a005d44171fb',
    'ca68a1755203a2343568128ed51bc13695f899e850d68b9cc839addee0b2f5bd',
    '96035065dfe20a4a53608cef6ed74af438ab4ab349204f88c7a0f158c31bd37d',
    '65bf659996a5cfd1778f6011a102c8c149e3f25a7a3f6201b79fdc37bc351c1e'
  ],
  'src/index.ts': [
    '822f17be58c0c1d06f73bb7a3dcbd14620952147fdf8d7f1c8906f1012674f18',
    '8f5a4a0b325c0217bfb73a3143d56e79dd100b0e1376e488c6e1783a5019f042',
    'a78e69d0c2565173c08ca580ebd1f640e9c6fcecee7cecf58a36ce2a82ad96c2',
    '06c864f496f814f388ecf810d7ccff61b81ebcb434b45b46ed19a0ccf0fdb201',
    '343e6054fb7cc512f235739c53d9e19768e90960ca038f17f1fd795717c0df46',
    'd2a391e29938de24f23bc6ca138f51609c35ba99311b9e32878a5937165d2952',
    '550ce92a0e8e7c28b49eb84db49a10788f217ea201519c2bd25ab70642040c31',
    '8c8f08ae77705c0b8368916230d8a08dcf0547ed992e5cfee4223126b513af09',
    '63408c70e7633326bcbdc0b210bb7e1ae183e648d047bba0954ad041608c3a05',
    '9710312cdbf7abedf83026336b17e8fc65b027a1ddf7bf3865584463f691a942',
    'de7732aaea0e5007688a2fa53de72d26c970f0ff28ab3247f0addaa99ab27a85',
    '798961caea13cf6c69c011cd91f4d6040264faff07be5448e0284d874986ee8d',
    '973b7b60487ed19b265494ec3e97ebc13793de877fe8158b20968713083451d2',
    '0ff7488c23348df0a713fe769846335b2c2a3c168adc60c3b8be80c73c1c2b9b',
    '39d0abdd7ba6b301f66bfa974f6eabedb301fc88fbfed1e2b2f03537007324f8',
    '0ed2f476b921e75ea7a272e20cfcbc74f1da694909d083f3622864146757a3bf',
    'b238609df3df1356f8c1ffb8ab38ace6ca125931e43eddec8aafa75c25918626',
    '86c25ddf6b1eb67c1b07601b049e92c1b835f4c8f34940f961a2efb572c29f89'
  ],
  'package.json': [
    '304d3c7084ac8c0d59f83461fbdf4cb97feb64f9a19062ed8345e520b637247c',
    'bb0fcb4d253b13d7116c659da2be09774b674c10a8b82823d08e5acf88c64c82',
    'dfc8712f1dc893048abc19198115d700c816667d739d6811a77b8e899b24b33f',
    '84cf88bc7a97efeeb21c9089ade4cea7fe91c974a0d4cebc64a90f80d4c1364f',
    '0918f65b85e7c2c0550d782bd43297ddde4661dff2e07ff4c3b4d4017a882ac0',
    'ae68a45b0e34416ceeaf29907f6206b9ebeb42c9cdf4c787be59ef91a082345c'
  ],
  'src/intake.ts': [
    '5bf727f391a7b15d25d46294795072bd1b26da60ac5f8aa5034300d872be4f1f',
    'ba3cd6806344732c37b75c7129174937508fe62a176b7758d211cdd081fbdc9f',
    '240f97dfd483001d52d8e1d6a35fbaa93fd68fdb51ec3e886081f7e5c8d377da',
    'e120a48607496e4abb473f4b8fe85cc7382ede427d8a710e2d8b65cac7e6dd27',
    '24fc9e0dad86d1add5bc303d93158875edab601529e1c9edfdc24b3a467a1840',
    'f64a8842f7adee76b75cb6a27caeb0d898c28cec09d6940c17748d89c8f5caef',
    '952cc2a8f7aef1ac16199fda5c977ad586957098febca10b6803218256a65f03',
    'fbf6373757e323ee197a0533ec84478587442b794c67145798eb893f7392c231',
    '93bca78e97dd278d7049158ebd80a5cda63606a787763bb95b4cd32eff8f6ef7',
    'cac97c81d5392988a0287f8cdbf32a5025c83a510c945f3bf42b3acf405b06f8',
    'c2ec3890f551a59b5a86b1ad8fdc21e8a31163e1ffc62c1ee3aea209e2656e8e',
    '0869bb78d9a09b838c21d7335b99bfe7aa7110f2b0eb9d17762d052496bb7489',
    '39b540b68acb731232903630deca58a52d32a43ff17edfece6ea844e2ba2bc10',
    '8e2ba4f60e69126ce140a957dabeea83287bf649e104190e48a4c9a2789d1f00',
    'd5ce86d84f13f8a2c3ba57c4da1f52c678403fa905aa0b19004bbe6f2f1a3fd9',
    '11c9fe3deea502f25feee28a13078a609c4745fab585839cdfa6dff4cadf15fb',
    '6b5b9e034b8dac5ef6413369275908ef1003b1042b9bd259cf80313393e5b8b1',
    '676539c40ee5a7a7a23813922c0ec03b887ff8e153215e03024fc57d82983aeb',
    '95fa28c450b93bad6d446806ac347ca9201c7c04cf6b4cc4d6e094bc9ec667c9',
    '8ae424dfaeb10e9d181cdf308e797db5db1cf787538f1719ed310d977b32e282',
    'ad4182b749296dc625f5260bcc91a158e7dc325c8ed33ec074982af502868215',
    '5422a3296ab0992e28422c6b33938cc0b4192d6c7d2774f97cb5b25e8a55eae1',
    '5b881ca0253513b70f4490a8867f517233ae353eceea92aaf849c9979842d142',
    '968d46e178d3895415652c9c72737fa0d454e7680ed8118fe85635e17c024c24',
    '09335e6e99d3d00473b7ad2fe8c4f110290e9c92817adb1ad0b7f4b36b2f926a',
    '676c59bd01ddd2141ce454d9652aefcd3f66135332ec0ba2e740b9397cda55b4',
    'eb164f7d2b3f85653f04131a3e0038b549ba9a45dd9508e5b110c418cdd8d847',
    '7e8fc91a24a60bc176ea39968492fdec94cc39807edfbccd8b66e392928ee110',
    '0445f8f8255623904f933462a3d4ffc4d04101723d07c5f8d838d623e5c7ced7',
    '4f446ab6f4d7b78097b880e6c4248dafa4e1ac607a1c75bda14fcfe0df151691',
    '04b197bd81ae9d660d8f2fea733192563293adb2d5834dc30bc39405252f31bb',
    'eecc5e2c31c97303c10bf1060dd6eeacee59180ba511d73f53b892be31f9c206',
    '6196c140e9c8f2bdf1ce67d61d99e9b5ddf1b3f4978de9e6b8daa14226051e90',
    '3195d26b5f257d2039c75cb53e9618427775477dfac44a4d91eadb28791f61f8',
    '5b8dad50e42259369ad5763384a47efad8d8f494ba5a83188b533960b9d5b72b',
    'c14d330e057c7db4cb0fb5554a9f918f7e6e46d29cfad53a77d16f53af737414',
    '7321c8eaae46bbbafab144fdb724cfdf897e3be8ebb4e2593785e3594fd3dff6',
    'ab9a3975e9066deecd2e6e5dea24db1b200190f2f2d8cb959fd076ff7cabce00',
    '755badce34ff1ff8d2111ef1205c39c4f1fef625834766aec13e8f8835791a39',
    '9f5de07b40ee25bece2aae772d6a158fca2c3b6fd18b77b85afb2cb479d88432'
  ],
  'src/field-sync/attachment-progress.ts': [
    '79fd2f669c53af56bde95b8df3a1c480b0095e354ea6f56a3d519045df81c983'
  ],
  'src/field-sync/checkpoint.ts': [
    '42b3b09d520432972e317667abcd6f5c316a6df5ceab9b36674afd073cd6e8a1'
  ],
  'src/field-sync/map-parent.ts': [
    '03871f8db9bd9fb5cef47910bd12dc5e31fd93b91438fa11c2342ea3252d7238'
  ],
  'src/field-sync/merge-field.ts': [
    'c318f56d054a5bffa64148039a9beee01a97d8594e8897fd936c44fcc7dc8a09'
  ],
  'src/field-sync/pending-edit.ts': [
    'e1f75bb8b141b5c6a220cc575b877e61dada12ca6ca7fcc892151e73d479ab4b',
    'fc5dd851ba991cb7dab1063ab350d5b1bb073acd0d8b9a04c0641f03857a14d6'
  ],
  'src/field-sync/snapshot-diff.ts': [
    'ecd0ff7bc1348f470f453ab3e80819c13f98933ff6493886b1df20430f4617d3'
  ],
  'src/field-sync/sync-health.ts': [
    'f29e0e3e65a980e966d444ec3d8e1f516eb713a1320e9f4f5f191f9c956c22a8',
    '275888a0ce3b098073110339ef033b76a24b94cdd84729b6b2692d7c02dc9519'
  ],
  'src/field-sync/sync-session.ts': [
    'eac45eeaca1e87233d060781d3868450e41191d2ce869b38f688bc1fb727db11'
  ],
  'src/intake-embeddings.ts': [
    'fc515f4476ed3606afc1aa1f3b89e8f3b4341ad7bb7a6ac81c047f3550279de6',
    '8cbbe8047f5a795b85032acca08aeb349e837a1654f0dee2b26ec6f1f0cc54c7',
    '21b09bc109df850371f52757f7854eceec08ba70ae3e76dea77208ba74c7a654',
    '19f011ef0583ad3b0506788ed90ad7f759eb41a2b711d9e2a7bb2777d1138d3c'
  ],
  'src/staff-calendar.ts': [
    'a019146b1c6c346cad9f59019d35456842a4286d5601b575538cbe9a6ada89c2',
    '3d508dbba9d3ef450b35e89f0cac6789ffeb1c8dbb6b98bdf9c6b04f7c1a8ecf',
    'bdb54e4e8a3af50b3b9618b781f2ea5f098b0eb3849ea3f5b9688072e3a8778a'
  ]
};

function generatedRuntimeContent(name: string, content: Buffer): Buffer {
  if (name === 'package.json') {
    const pkg = JSON.parse(content.toString());
    // The generated app's `build` is the production Next build; `typecheck` stays the separate
    // TypeScript-only check and both servers keep their loopback bind. The monorepo manifest
    // itself is not touched, and no other manifest (the shared package included) passes here.
    const scripts = { ...withoutMonorepoTooling(pkg).scripts, build: 'next build' };
    content = Buffer.from(
      `${JSON.stringify({ ...withoutMonorepoTooling(pkg), scripts, dependencies: { ...pkg.dependencies, '@fmweb/shared': 'file:./shared' } }, null, 2)}\n`
    );
  } else if (name === 'vitest.config.ts') {
    content = Buffer.from(
      content.toString().replace("'../shared/src/index.ts'", "'./shared/src/index.ts'")
    );
  }
  if (MANAGED_TEMPLATE_FILES[name]) {
    const source = content.toString('utf8');
    const stamped = source.replace(
      /^(\/\/|\/\*) fmweb-managed: runtime template v27\b/m,
      `$1 fmweb-managed: runtime template v${RUNTIME_TEMPLATE_VERSION}`
    );
    if (stamped !== source) return Buffer.from(stamped);
  }
  return content;
}

export function normalizedHash(content: Buffer): string {
  return createHash('sha256').update(content.toString('utf8').replace(/\r\n/g, '\n')).digest('hex');
}

/**
 * Whether an existing copy of a managed file may be replaced by the shipped one.
 * - older marker: refreshed only if it is byte-for-byte (line endings aside) a version we shipped
 *   with a marker; an edited copy keeps its marker line, so the marker alone proves nothing;
 * - current or newer marker: nothing to do;
 * - no marker: refreshed only if it is a version we shipped before markers existed.
 * Anything else is the user's and is left alone ('edited').
 */
export function decideManagedRefresh(
  existing: Buffer,
  legacyHashes: string[],
  markedHashes: string[],
  currentVersion: number = RUNTIME_TEMPLATE_VERSION
): 'refresh' | 'current' | 'edited' {
  // The marker sits on the first line of most managed files, but a client component must start
  // with its directive, so the marker lives a line or two below there. Scanning the head keeps
  // such a file recognisable instead of reporting a file nobody edited as edited.
  const head = existing.toString('utf8').split(/\r?\n/).slice(0, 5);
  let marker: RegExpExecArray | null = null;
  for (const line of head) {
    marker = MANAGED_MARKER.exec(line);
    if (marker) break;
  }
  const hash = normalizedHash(existing);
  if (marker) {
    if (Number(marker[1]) >= currentVersion) {
      return 'current';
    }
    return markedHashes.includes(hash) ? 'refresh' : 'edited';
  }
  return legacyHashes.includes(hash) ? 'refresh' : 'edited';
}

/** Raised when the runtime template is not part of this installation of the extension. */
export class RuntimeTemplateUnavailableError extends Error {
  public constructor() {
    super(
      'The FM Web preview is not available in this installation. This installation is missing its runtime-next and shared template packages. Reinstall the extension or rebuild it from the sureforge-fm-data-api source repository.'
    );
    this.name = 'RuntimeTemplateUnavailableError';
  }
}

/**
 * Where the runtime template lives for an extension installed at `extensionRoot`, or undefined when
 * this installation does not carry it. The
 * generator and the activation-time context key both use this, so a command is hidden exactly when
 * invoking it would fail with RuntimeTemplateUnavailableError.
 */
export async function resolveRuntimeTemplateRoot(
  extensionRoot: string,
  preferSource = false
): Promise<string | undefined> {
  const packaged = path.join(extensionRoot, 'dist', 'fmweb-template', 'runtime-next');
  const sourceCandidates = [
    // path-join disposition: the extension folder and the fixed "runtime-next" package name; no input chooses these parts.
    path.join(extensionRoot, '..', 'runtime-next'),
    // path-join disposition: the extension folder and a fixed package name; the folder is only read.
    path.join(extensionRoot, 'runtime-next'),
    // path-join disposition: the extension folder and a fixed template folder name; no input chooses these parts.
    path.join(extensionRoot, 'src', 'runtime-template')
  ];

  const candidates = preferSource
    ? [...sourceCandidates, packaged]
    : [packaged, ...sourceCandidates];
  for (const candidate of candidates) {
    if (
      candidate === packaged &&
      !(
        await Promise.all(
          [
            path.join(candidate, 'preview-server.mjs'),
            path.join(candidate, '..', 'shared', 'package.json'),
            path.join(candidate, '..', 'shared', 'src', 'index.ts')
          ].map(exists)
        )
      ).every(Boolean)
    )
      continue;
    // path-join disposition: the candidate is one of the fixed template roots above and "package.json" is a fixed name.
    if (await exists(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }

  return undefined;
}

/** The context key the preview commands' menu entries depend on. */
export const PREVIEW_AVAILABLE_CONTEXT_KEY = 'filemaker.fmWebPreviewAvailable';

/** Sets the context key from what this installation carries. Returns the value it set. */
export async function publishPreviewAvailability(
  extensionRoot: string,
  setContext: (key: string, value: boolean) => Thenable<unknown> | void,
  preferSource = false
): Promise<boolean> {
  const available = await resolveRuntimeTemplateRoot(extensionRoot, preferSource).then(
    (root) => root !== undefined,
    () => false
  );
  await setContext(PREVIEW_AVAILABLE_CONTEXT_KEY, available);
  return available;
}

const PREVIEW_ENV_MARKER = '# Preview credentials are passed only to the private server process.\n';

/** Preview keys and displayed relative names always use forward slashes. */
export function toPosixRelative(name: string): string {
  return name.replace(/\\/g, '/');
}

export function isExpectedPreviewDirectory(name: string, expected: Iterable<string>): boolean {
  const prefix = `${toPosixRelative(name)}/`;
  return [...expected].some((file) => toPosixRelative(file).startsWith(prefix));
}

export class FmWebRuntimeGenerator {
  public constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly fmWebProjectService: FmWebProjectService,
    private readonly logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
  ) {}

  /** Provenance for non-template files is held in this extension process, never in the repository. */
  private readonly ownOutput = new Map<string, Buffer>();

  /** Every executable input must match bytes shipped with the extension. */
  public async previewTemplateFiles(): Promise<Map<string, Buffer>> {
    const root = await this.resolveTemplateRoot();
    if (!root) throw new RuntimeTemplateUnavailableError();
    const files = new Map<string, Buffer>();
    for (const name of await collectFiles(root, root)) {
      const content = await readFile(path.join(root, name));
      files.set(name, generatedRuntimeContent(name, content));
    }
    const shared = path.join(root, '..', 'shared');
    for (const name of [
      'package.json',
      ...(await collectFiles(path.join(shared, 'src'), path.join(shared, 'src'))).map(
        (file) => `src/${file}`
      )
    ]) {
      let content = await readFile(path.join(shared, name));
      if (name === 'package.json')
        content = Buffer.from(
          `${JSON.stringify({ ...withoutMonorepoTooling(JSON.parse(content.toString())), main: 'src/index.ts', types: 'src/index.ts', scripts: {} }, null, 2)}\n`
        );
      files.set(`shared/${name}`, content);
    }
    return files;
  }

  public async inspectPreviewFiles({ forRegeneration = false } = {}): Promise<string[]> {
    return [...(await this.previewFileChanges(forRegeneration)).keys()].sort();
  }

  private async previewFileChanges(forRegeneration: boolean): Promise<Map<string, string[]>> {
    this.assertWorkspaceTrusted();
    const root = this.getGeneratedRuntimeRoot();
    await this.assertSafeFolder(root);
    const expected = await this.previewTemplateFiles();
    for (const [name, bytes] of this.ownOutput) expected.set(name, bytes);
    // Accept only the exact harmless comment left by an earlier extension session.
    expected.set('.env.local', Buffer.from(PREVIEW_ENV_MARKER));
    // This file only controls Git; accept the exact extension-generated ignore list across sessions.
    expected.set('.gitignore', Buffer.from('.env.local\n.env*.local\nnode_modules\n.next\n'));
    const changes = new Map<string, string[]>();
    const addChange = (entry: string, name: string): void => {
      const targets = changes.get(entry);
      if (targets) targets.push(name);
      else changes.set(entry, [name]);
    };
    const visit = async (dir: string, unexpectedFolder?: string): Promise<boolean> => {
      let hasProtectedFiles = false;
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return [];
          throw error;
        }
      )) {
        if (
          entry.name === 'node_modules' ||
          entry.name === '.next' ||
          (forRegeneration && preserveOnRegeneration(entry.name))
        ) {
          hasProtectedFiles = true;
          continue;
        }
        const full = path.join(dir, entry.name);
        const relative = path.relative(root, full);
        const name = toPosixRelative(relative);
        const info = await lstat(full);
        const expectedDirectory = isExpectedPreviewDirectory(name, expected.keys());
        if (info.isDirectory() && (expectedDirectory || forRegeneration)) {
          const group = unexpectedFolder ?? (expectedDirectory ? undefined : name);
          const protectedBelow = await visit(full, group);
          if (protectedBelow) hasProtectedFiles = true;
          else if (group) addChange(group, relative);
        } else if (
          !info.isFile() ||
          !expected.has(name) ||
          info.size !== expected.get(name)!.length ||
          !(await readFile(full)).equals(expected.get(name)!)
        ) {
          addChange(unexpectedFolder ?? name, relative);
        }
      }
      return hasProtectedFiles;
    };
    await visit(root);
    return changes;
  }

  /** Rescan the approved items and remove their unprotected contents from the bottom up. */
  public async removePreviewFiles(files: string[]): Promise<void> {
    const root = this.getGeneratedRuntimeRoot();
    const names = files.map(toPosixRelative);
    if (
      names.some(
        (name) =>
          !name ||
          name.includes('..') ||
          name.includes('\0') ||
          name.startsWith('/') ||
          /(?:^|\/)[a-z]:/i.test(name) ||
          !path.resolve(root, name).startsWith(`${root}${path.sep}`)
      )
    ) {
      throw new Error('Cannot remove files outside the generated runtime folder.');
    }
    if (
      names.some((name) =>
        name.split('/').some((part) => part === 'node_modules' || part === '.next')
      )
    ) {
      throw new Error('Cannot remove dependency or build folders.');
    }
    if (names.some((name) => name.split('/').some(preserveOnRegeneration))) {
      throw new Error('Cannot remove lockfiles or environment files.');
    }
    const changes = await this.previewFileChanges(true);
    const current = [...changes.keys()].sort();
    if (JSON.stringify(current) !== JSON.stringify(names))
      throw new Error('Preview files changed. Start again to review the new list.');
    for (const name of names.flatMap((name) => changes.get(name)!)) {
      const target = path.resolve(root, name);
      await this.assertSafeFolder(path.dirname(target));
      if ((await lstat(target)).isDirectory()) await rmdir(target);
      else await rm(target, { force: true });
      this.ownOutput.delete(name.split(path.sep).join('/'));
    }
  }

  public async generateRuntimeAppTemplate(): Promise<TemplateCopySummary> {
    this.assertWorkspaceTrusted();

    // Without the template there is nothing that could work: an older built-in fallback app
    // had no bridge client and depended on a `shared` package that only the repository has.
    const templateRoot = await this.resolveTemplateRoot();
    if (!templateRoot) {
      throw new RuntimeTemplateUnavailableError();
    }

    await this.fmWebProjectService.ensureProjectInitialized();

    const outputRoot = this.getGeneratedRuntimeRoot();
    await this.assertSafeFolder(outputRoot);
    await mkdir(outputRoot, { recursive: true });

    const templateFiles = await collectFiles(templateRoot, templateRoot);
    const created: string[] = [];
    const skipped: string[] = [];
    const updated: string[] = [];
    const needsManualUpdate: string[] = [];

    for (const relativePath of templateFiles) {
      const sourcePath = path.join(templateRoot, relativePath);
      const outputPath = path.join(outputRoot, relativePath);
      const managedKey = relativePath;
      const sourceContent = await readFile(sourcePath);
      const content = generatedRuntimeContent(relativePath, sourceContent);

      // lstat, not access: a link (even a dangling one) is something the user or the repository put
      // there, and a write would follow it to wherever it points. Leave it alone; for a managed
      // file say so, because the preview may then run with a stale or foreign copy.
      await this.assertSafeFolder(path.dirname(outputPath));
      const present = await lstat(outputPath).catch(() => undefined);
      if (present) {
        const legacyHashes = ['package.json', 'vitest.config.ts'].includes(relativePath)
          ? [...(MANAGED_TEMPLATE_FILES[managedKey] ?? []), normalizedHash(sourceContent)]
          : MANAGED_TEMPLATE_FILES[managedKey];
        if (present.isDirectory()) {
          throw new Error(
            `${relativePath} in the generated runtime is a folder, not a file; remove it and try again.`
          );
        }
        if (present.isSymbolicLink()) {
          skipped.push(relativePath);
          if (legacyHashes) {
            needsManualUpdate.push(relativePath);
            this.logger.warn('A managed runtime file is a symbolic link; it was not refreshed.', {
              file: relativePath
            });
          }
          continue;
        }
        const decision =
          normalizedHash(content) === normalizedHash(await readFile(outputPath))
            ? 'current'
            : legacyHashes
              ? decideManagedRefresh(
                  await readFile(outputPath),
                  legacyHashes,
                  content !== sourceContent
                    ? [...(SHIPPED_MARKED_HASHES[managedKey] ?? []), normalizedHash(sourceContent)]
                    : (SHIPPED_MARKED_HASHES[managedKey] ?? [])
                )
              : 'skip';
        if (decision === 'refresh') {
          await this.assertSafeFolder(path.dirname(outputPath));
          await writeManagedFile(outputPath, content);
          updated.push(relativePath);
        } else {
          skipped.push(relativePath);
          if (decision === 'edited') {
            needsManualUpdate.push(relativePath);
            this.logger.warn('A managed runtime file was edited and was not refreshed.', {
              file: relativePath
            });
          }
        }
        continue;
      }

      await this.assertSafeFolder(path.dirname(outputPath));
      await mkdir(path.dirname(outputPath), { recursive: true });
      await this.assertSafeFolder(path.dirname(outputPath));
      await writeManagedFile(outputPath, content);
      created.push(relativePath);
    }

    const sharedRoot = path.join(templateRoot, '..', 'shared');
    const sharedOutput = path.join(outputRoot, 'shared');
    // path-join disposition: the shared package folder and the names the template lists; the target is confined by assertSafeOutputFolder.
    const sharedFiles = [
      'package.json',
      ...(await collectFiles(path.join(sharedRoot, 'src'), path.join(sharedRoot, 'src')).then(
        (files) => files.map((file) => `src/${file}`)
      ))
    ];
    for (const file of sharedFiles) {
      const target = path.join(sharedOutput, file);
      const reported = `shared/${file}`;
      let content = await readFile(path.join(sharedRoot, file));
      if (file === 'package.json') {
        const pkg = JSON.parse(content.toString('utf8'));
        // Next transpiles this source package; no prebuilt/stale shared dist is copied.
        // The repository's own lint tooling is not copied either: a generated app does not lint itself.
        content = Buffer.from(
          `${JSON.stringify(
            {
              ...withoutMonorepoTooling(pkg),
              main: 'src/index.ts',
              types: 'src/index.ts',
              scripts: {}
            },
            null,
            2
          )}\n`
        );
      }
      await this.assertSafeFolder(path.dirname(target));
      const present = await lstat(target).catch(() => undefined);
      if (present) {
        const existingHash = present.isFile() ? normalizedHash(await readFile(target)) : undefined;
        const current = existingHash === normalizedHash(content);
        if (!current && existingHash && SHIPPED_SHARED_HASHES[file]?.includes(existingHash)) {
          await writeManagedFile(target, content);
          updated.push(reported);
          continue;
        }
        skipped.push(reported);
        if (!current) {
          needsManualUpdate.push(reported);
          this.logger.warn('A generated shared file was edited and was not refreshed.', {
            file: reported
          });
        }
      } else {
        await mkdir(path.dirname(target), { recursive: true });
        await this.assertSafeFolder(path.dirname(target));
        await writeManagedFile(target, content);
        created.push(reported);
      }
    }

    return {
      created,
      skipped,
      updated,
      needsManualUpdate,
      outputRoot
    };
  }

  public async listLayoutDefinitions(): Promise<
    Array<{ id: string; name: string; filePath: string }>
  > {
    this.assertWorkspaceTrusted();
    await this.fmWebProjectService.ensureProjectInitialized();

    const layoutsDir = this.fmWebProjectService.getLayoutsDirPath();
    const entries = await readdir(layoutsDir);
    const layouts = new Map<string, { id: string; name: string; filePath: string }>();

    for (const entry of entries) {
      if (!entry.endsWith('.layout.json')) {
        continue;
      }

      const filePath = path.join(layoutsDir, entry);
      try {
        const { id, name } = await readLayoutFile(filePath);
        if (!layouts.has(id) || entry === `${id}.layout.json`)
          layouts.set(id, { id, name, filePath });
      } catch (error) {
        this.logger.warn('Skipping invalid layout definition while generating runtime artifacts.', {
          filePath,
          error
        });
      }
    }

    return [...layouts.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  public async generateLayoutPage(layoutId?: string): Promise<GeneratedLayoutSummary> {
    this.assertWorkspaceTrusted();
    await this.fmWebProjectService.ensureProjectInitialized();

    const layouts = await this.listLayoutDefinitions();
    if (layouts.length === 0) {
      throw new Error('No layouts found. Create and save a layout first.');
    }

    const selected = layoutId ? layouts.find((entry) => entry.id === layoutId) : layouts[0];
    if (!selected) {
      throw new Error(`Layout with id "${layoutId}" was not found.`);
    }

    const parsed = await readLayoutFile(selected.filePath);
    const layout = (await this.fmWebProjectService.prepareLayout?.(parsed)) ?? parsed;
    const outputDir = this.getGeneratedLayoutsRoot();
    const outputPath = path.join(outputDir, `${layout.id}.layout.json`);

    try {
      if ((await lstat(outputPath)).isSymbolicLink()) throw new GenerationSkippedError(outputPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const skipped = await writeGeneratedFiles(
      [
        {
          path: outputPath,
          content: `${JSON.stringify({ $comment: GENERATED_MARKER, ...layout }, null, 2)}\n`
        }
      ],
      this.fmWebProjectService.getWorkspaceRoot?.() ?? this.fmWebProjectService.getProjectRoot()
    );
    if (skipped.length) throw new GenerationSkippedError(outputPath);

    return {
      id: layout.id,
      name: layout.name,
      sourcePath: selected.filePath,
      outputPath
    };
  }

  /** Remove the legacy public secret. Live credentials travel only in the server process environment. */
  public async writeBridgeEnv(baseUrl: string, token?: string): Promise<string> {
    this.assertWorkspaceTrusted();
    if (!SAFE_ENV_VALUE.test(baseUrl) || (token !== undefined && !SAFE_ENV_VALUE.test(token))) {
      throw new Error(
        'The bridge address or token contains characters that cannot be written to an env file.'
      );
    }
    const root = this.getGeneratedRuntimeRoot();
    await this.assertSafeFolder(root);
    await mkdir(root, { recursive: true });
    await this.ensureRuntimeGitignore(root);
    const envPath = path.join(root, '.env.local');
    await refuseSymlink(envPath);
    const content = PREVIEW_ENV_MARKER;
    await writeOwnerOnlyFile(envPath, content);
    this.ownOutput.set('.env.local', Buffer.from(content));
    return envPath;
  }

  /** Revoke the generated preview's saved bridge address and token without removing user env values. */
  public async clearBridgeEnv(): Promise<void> {
    const runtimeRoot = this.getGeneratedRuntimeRoot();
    await this.assertSafeFolder(runtimeRoot);
    const envPath = path.join(runtimeRoot, '.env.local');
    await refuseSymlink(envPath);
    if (!(await exists(envPath))) return;
    const existing = await readFile(envPath, 'utf8');
    const kept = existing
      .split(/\r?\n/)
      .filter(
        (line) =>
          !/^\s*(?:export\s+)?(?:NEXT_PUBLIC_)?FMWEB_BRIDGE_(?:URL|TOKEN)\s*=/.test(line) &&
          !line.startsWith('# Preview credentials are passed only')
      )
      .join('\n');
    if (kept.trim().length === 0) {
      await rm(envPath, { force: true });
    } else {
      await writeOwnerOnlyFile(envPath, kept);
    }
  }

  private async ensureRuntimeGitignore(runtimeRoot: string): Promise<void> {
    // path-join disposition: the generated runtime folder and a fixed ".gitignore" name; the folder is confined by assertSafeOutputFolder.
    const gitignorePath = path.join(runtimeRoot, '.gitignore');
    const required = ['.env.local', '.env*.local', 'node_modules', '.next'];
    const current = (await exists(gitignorePath)) ? await readFile(gitignorePath, 'utf8') : '';
    const present = new Set(current.split(/\r?\n/).map((line) => line.trim()));
    const missing = required.filter((line) => !present.has(line));
    if (missing.length === 0) {
      return;
    }

    const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
    await refuseSymlink(gitignorePath);
    await writeFile(gitignorePath, `${current}${prefix}${missing.join('\n')}\n`, 'utf8');
  }

  private async assertSafeFolder(directory: string): Promise<void> {
    await assertSafeOutputFolder(
      directory,
      this.fmWebProjectService.getWorkspaceRoot?.() ?? this.fmWebProjectService.getProjectRoot()
    );
  }

  public getGeneratedRuntimeRoot(): string {
    return path.join(this.fmWebProjectService.getGeneratedDirPath(), 'runtime-next');
  }

  public getGeneratedLayoutsRoot(): string {
    return path.join(this.fmWebProjectService.getGeneratedDirPath(), 'layouts');
  }

  private resolveTemplateRoot(): Promise<string | undefined> {
    return resolveRuntimeTemplateRoot(
      this.context.extensionUri.fsPath,
      this.context.extensionMode !== vscode.ExtensionMode.Production
    );
  }

  private assertWorkspaceTrusted(): void {
    if (!this.fmWebProjectService.isWorkspaceTrusted()) {
      throw new Error('Workspace trust is required for FM Web runtime generation.');
    }
  }
}

function preserveOnRegeneration(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    [
      'package-lock.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      'npm-shrinkwrap.json',
      'bun.lockb',
      'node_modules',
      '.next'
    ].includes(lower) || lower.startsWith('.env')
  );
}

async function collectFiles(rootDir: string, currentDir: string): Promise<string[]> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const result: string[] = [];

  for (const entry of entries) {
    // Never copy local env files (they can hold a bridge token) or build output.
    if (
      entry.name === 'node_modules' ||
      entry.name === '.next' ||
      entry.name === '.vite' ||
      entry.name === '.npmrc' ||
      entry.name.startsWith('.env')
    ) {
      continue;
    }
    // Coverage output of the repository's own gates: a report of a run that has nothing to do
    // with the app, and it changes with every run.
    if (entry.isDirectory() && entry.name === 'coverage') {
      continue;
    }
    // The lint configuration of the repository: a generated app does not lint itself, and the
    // file names packages the app does not have.
    if (entry.isFile() && entry.name === 'eslint.config.mjs') {
      continue;
    }

    // path-join disposition: the folder being listed and the name the listing gives; a file name cannot climb out of its folder.
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectFiles(rootDir, fullPath);
      result.push(...nested);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    result.push(toPosixRelative(path.relative(rootDir, fullPath)));
  }

  return result.sort((left, right) => left.localeCompare(right));
}

/**
 * Writes a generated file so that a link planted at the target cannot redirect the write: the content
 * goes to a new temporary file in the same folder and is renamed over the target. `rename` replaces
 * the directory entry (a symbolic link is replaced, never followed), so there is no moment between a
 * check and the write at which a link can take effect; the result is checked afterwards. A hard link
 * is not written through either: the other name keeps the old content. A folder at the target is
 * reported in plain words instead of as a raw EISDIR.
 */
export async function writeManagedFile(target: string, content: Buffer | string): Promise<void> {
  const existing = await lstat(target).catch(() => undefined);
  if (existing?.isDirectory()) {
    throw new Error(
      `${path.basename(target)} in the generated runtime is a folder, not a file; remove it and try again.`
    );
  }
  // path-join disposition: the folder of the already confined target and a random temporary name; the rename replaces the target.
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  );
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    // The replacement keeps the permission bits of the file it replaces (an executable stays one, a
    // file the user made owner-only stays owner-only); a new file is owner-only.
    if (existing?.isFile()) {
      await chmod(temporary, existing.mode & 0o777).catch(() => undefined);
    }
    await renameReplacing(temporary, target);
  } catch (error) {
    // Also reached when the write itself failed part way (disk full): never leave the .tmp behind.
    await rm(temporary, { force: true }).catch(() => undefined);
    if (
      (error as NodeJS.ErrnoException).code === 'EISDIR' ||
      (error as NodeJS.ErrnoException).code === 'ENOTEMPTY'
    ) {
      throw new Error(
        `${path.basename(target)} in the generated runtime is a folder, not a file; remove it and try again.`,
        { cause: error }
      );
    }
    throw error;
  }
  const written = await lstat(target);
  if (!written.isFile()) {
    throw new Error(
      `${path.basename(target)} in the generated runtime could not be written as a regular file; remove it and try again.`
    );
  }
}

/** Writes via a new owner-only temporary file and renames it over the target (never follows a link). */
async function writeOwnerOnlyFile(target: string, content: string): Promise<void> {
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try {
    await chmod(temporary, 0o600).catch(() => undefined);
    await renameReplacing(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
