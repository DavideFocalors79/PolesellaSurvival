import fs from 'node:fs/promises';
import path from 'node:path';
import type { AiConfigPublic } from '../shared/types.ts';

type Config = {
  provider: 'openai' | 'compatible' | 'gemini';
  baseUrl: string;
  model: string;
  apiKey: string;
};

const dataDirectory = path.resolve(process.cwd(), 'data');
const configFile = path.join(dataDirectory, 'config.json');
const defaultConfig: Config = {
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4.1-mini',
  apiKey: ''
};

export async function readConfig(): Promise<Config> {
  await fs.mkdir(dataDirectory, { recursive: true });
  try {
    const saved = JSON.parse(await fs.readFile(configFile, 'utf8')) as Partial<Config>;
    return { ...defaultConfig, ...saved };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { ...defaultConfig };
  }
}

export async function updateConfig(input: Partial<Config>): Promise<AiConfigPublic> {
  const current = await readConfig();
  const next: Config = {
    provider: input.provider === 'compatible' || input.provider === 'gemini' ? input.provider : 'openai',
    baseUrl: (input.baseUrl || current.baseUrl).trim().replace(/\/+$/, ''),
    model: (input.model || current.model).trim(),
    apiKey: input.apiKey === undefined || input.apiKey === '__KEEP__' ? current.apiKey : input.apiKey.trim()
  };
  await fs.writeFile(configFile, JSON.stringify(next, null, 2), { mode: 0o600 });
  return publicConfig(next);
}

export function publicConfig(config: Config): AiConfigPublic {
  const key = config.apiKey;
  return {
    configured: Boolean(key && config.model),
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    keyHint: key ? `${key.slice(0, 4)}••••${key.slice(-4)}` : ''
  };
}
