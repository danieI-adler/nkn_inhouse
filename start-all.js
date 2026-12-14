const { spawn } = require('child_process');

console.log('[start-all] Iniciando API Fastify + WebSocket...');
const api = spawn('npm', ['--workspace=apps/api', 'run', 'start'], {
  stdio: 'inherit',
  shell: true,
});

console.log('[start-all] Conectando Bot do Discord...');
const bot = spawn('npm', ['--workspace=apps/bot', 'run', 'start'], {
  stdio: 'inherit',
  shell: true,
});

api.on('exit', (code, signal) => {
  console.error(`[start-all] Processo da API encerrou (code=${code}, signal=${signal})`);
});

bot.on('exit', (code, signal) => {
  console.error(`[start-all] Processo do Bot encerrou (code=${code}, signal=${signal})`);
});

process.on('SIGTERM', () => {
  api.kill('SIGTERM');
  bot.kill('SIGTERM');
  process.exit(0);
});

process.on('SIGINT', () => {
  api.kill('SIGINT');
  bot.kill('SIGINT');
  process.exit(0);
});
