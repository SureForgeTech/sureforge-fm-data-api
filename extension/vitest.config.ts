import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    globals: true,
    setupFiles: ['test/setup.ts'],
    // Vitest's 5 s default is not achievable on the Windows cross-platform job when the runner
    // stalls. Five files have failed a legitimate test at 5000ms on it: fmWebRuntimeTemplate,
    // generatorFollowups, fmWebPreviewProcess, fmWebTemplatePackaging and buildIdentity. #727 and
    // #738 fixed two of them with per-file budgets; this sets the default instead, so a sixth file
    // does not need its own pull request. 30 s matches those budgets and is far inside the job's
    // 35-minute timeout - a test that really hangs still fails, just later. The per-file budgets
    // stay as documentation of which files needed it first.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      // A failing run still reports and writes lcov: without this the red run that
      // needs the coverage data is the one run that produces none.
      reportOnFailure: true,
      reportsDirectory: './coverage',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/webviews/*/ui/**'],
      // About two points below the socket-restricted measurement (2026-10-21):
      // lines 84.04%, statements 83.79%, functions 82.51%, branches 78.96%.
      // All source files remain included; CI also runs the socket-dependent tests.
      // Raise floors as coverage improves; never lower them to make a PR pass.
      thresholds: {
        lines: 82,
        statements: 81.5,
        functions: 80.5,
        branches: 76.5
      }
    }
  }
});
