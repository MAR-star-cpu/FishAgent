import { createApp } from './app.js';
import { loadConfig, validateProductionConfig } from './config.js';

const config = loadConfig();
try {
  validateProductionConfig(config);
} catch (error) {
  console.error(`refusing to start in production: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const runtime = createApp(config);
await runtime.listen();
console.log(`xianyu-agent-server listening on ${runtime.config.host}:${runtime.config.port} repairMode=${runtime.autoReplyRepair.currentMode} primaryRoute=${runtime.autoReplyRepair.currentMode === 'enforce' ? 'repair' : 'compatibility'} verificationBrowser=${runtime.config.xianyuVerificationBrowserMode} verificationSlider=${runtime.config.xianyuVerificationSliderMode} verificationHeadless=${runtime.config.xianyuVerificationBrowserHeadless}`);

const shutdown = async (signal: string) => { console.log(`received ${signal}, shutting down`); await runtime.close(); process.exit(0); };
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
