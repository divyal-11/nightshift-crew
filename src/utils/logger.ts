import { appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const LOG_DIR = resolve('runs');
const LOG_FILE = resolve('runs/night-shift.log');

export class Logger {
  constructor(private context: string = 'NightShift') {
    if (!existsSync(LOG_DIR)) {
      mkdirSync(LOG_DIR, { recursive: true });
    }
  }

  private write(level: string, message: string, meta?: any) {
    const timestamp = new Date().toISOString();
    const metaStr = meta ? ` ${JSON.stringify(meta)}` : '';
    const line = `[${timestamp}] [${level}] [${this.context}] ${message}${metaStr}\n`;
    try {
      appendFileSync(LOG_FILE, line, 'utf8');
    } catch {}
    if (level === 'ERROR') {
      console.error(line.trim());
    } else {
      console.log(line.trim());
    }
  }

  info(message: string, meta?: any) {
    this.write('INFO', message, meta);
  }

  warn(message: string, meta?: any) {
    this.write('WARN', message, meta);
  }

  error(message: string, meta?: any) {
    this.write('ERROR', message, meta);
  }

  debug(message: string, meta?: any) {
    this.write('DEBUG', message, meta);
  }
}
