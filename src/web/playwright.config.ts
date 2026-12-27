import { defineConfig, devices } from '@playwright/test';

// The tests run the built client against tests/DevHost, the server without BizHawk. Build both first:
// `pnpm run build` here, and `dotnet build -c Release tests/DevHost` at the repository's root.
//
// They are silent: DevHost sends zeros, and headless Chromium is muted by Playwright. Firefox also
// plays into the operator's beamdump sink where there is one; elsewhere no device has that name, and
// it uses the default.
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  reporter: 'list',
  projects: [
    { name: 'webkit-iphone', use: { ...devices['iPhone 15'] } },
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: { firefoxUserPrefs: { 'media.cubeb.output_device': 'Speakers (beamdump)' } },
      },
    },
  ],
});
