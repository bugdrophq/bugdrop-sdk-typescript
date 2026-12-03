import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function createAnonymousNpm(directory, registry) {
  const userConfig = join(directory, 'user.npmrc');
  const globalConfig = join(directory, 'global.npmrc');
  // npm loads the user and global configuration as separate sources.
  const emptyConfig = { flag: 'wx', mode: 0o600 };
  await writeFile(userConfig, '', emptyConfig);
  await writeFile(globalConfig, '', emptyConfig);

  return (args) =>
    execFileSync('npx', ['--yes', 'npm@11.19.1', ...args, `--registry=${registry}`], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        npm_config_userconfig: userConfig,
        npm_config_globalconfig: globalConfig,
      },
      encoding: 'utf8',
      timeout: 90_000,
    });
}
