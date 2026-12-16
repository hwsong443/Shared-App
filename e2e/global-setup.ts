import { waitFor } from '../scripts/emulator-rest.mjs';
import { env } from './helpers';

export default async function globalSetup() {
  const ok = (await waitFor(`http://${env.authHost}/`, 30_000)) && (await waitFor(`http://${env.fsHost}/`, 30_000));
  if (!ok) throw new Error('Test emulators are not running. Use “npm run test:local”, which starts isolated emulators first.');
}
