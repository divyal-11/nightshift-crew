// Entrypoint for nightshift-crew Omega workflow
import { runNightShiftWorkflow } from './nightshift-crew-main.js';

runNightShiftWorkflow().catch((err: unknown) => {
  console.error('Fatal error in Night Shift Crew:', err);
  process.exitCode = 1;
});
