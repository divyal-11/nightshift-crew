import { promises as fs } from 'node:fs';

export class CheckpointManager<T = unknown> {
  constructor(private file: string) {}
  async load(): Promise<T | undefined> {
    try {
      const data = await fs.readFile(this.file, 'utf8');
      return JSON.parse(data) as T;
    } catch (e: any) {
      if (e.code === 'ENOENT') return undefined;
      throw e;
    }
  }
  async save(obj: T): Promise<void> {
    const tmp = this.file + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(obj, null, 2));
    await fs.rename(tmp, this.file);
  }
}
