import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_URL = pathToFileURL(join(BACKEND, 'src', 'config.js')).href;

// Load the config in a new process. Only RAINDROP_ENV_FILE is set, so this test's
// environment cannot leak into the result.
function loadConfig(envFileText) {
  const file = join(mkdtempSync(join(tmpdir(), 'rs-config-')), 'custom.env');
  writeFileSync(file, envFileText);
  const out = execFileSync(process.execPath, ['-e', `import(${JSON.stringify(CONFIG_URL)}).then(m => console.log(JSON.stringify(m.config)))`], {
    env: { PATH: process.env.PATH, RAINDROP_ENV_FILE: file },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

test('RAINDROP_ENV_FILE selects the env file that is read', () => {
  const config = loadConfig('RAINDROP_CLIENT_ID=from-custom-file\n');
  assert.equal(config.raindrop.clientId, 'from-custom-file');
});

test('storage settings are read from the env file', () => {
  const config = loadConfig('DATA_KEY_FILE=/srv/rs/key\n');
  assert.equal(config.keyFile, '/srv/rs/key');
});

test('the redirect URL follows the port when none is set', () => {
  const config = loadConfig('PORT=9123\n');
  assert.equal(config.port, 9123);
  assert.equal(config.raindrop.redirectUri, 'http://127.0.0.1:9123/oauth/callback');
});

test('the embeddings are off without a token and have defaults for the endpoint and the model', () => {
  const config = loadConfig('');
  assert.equal(config.embed.token, '');
  assert.equal(config.embed.endpoint, 'https://openrouter.ai/api/v1');
  assert.equal(config.embed.model, 'baai/bge-m3');
});

test('the embeddings settings are read from the env file', () => {
  const config = loadConfig('embed_endpoint=https://embed.example/v1/\nembed_token=secret\nembed_model=other/model\n');
  assert.deepEqual([config.embed.endpoint, config.embed.token, config.embed.model], ['https://embed.example/v1', 'secret', 'other/model']);
});

test('the suggestions use OpenRouter and the embeddings key when no chat endpoint or token is set', () => {
  const config = loadConfig('embed_token=or-key\n');
  assert.equal(config.llm.endpoint, 'https://openrouter.ai/api/v1');
  assert.equal(config.llm.token, 'or-key');
  assert.equal(config.llm.model, 'qwen/qwen4-35b-a3b');
  assert.equal(config.llm.batchModel, 'qwen/qwen4-35b-a3b');
});

test('a chat endpoint that is not the embeddings endpoint never gets the embeddings key', () => {
  const config = loadConfig('embed_token=or-key\nAPI_Endpoint=https://other.example/v1\n');
  assert.equal(config.llm.endpoint, 'https://other.example/v1');
  assert.equal(config.llm.token, '');
});

test('the chat token and the models of the env file win over the defaults', () => {
  const config = loadConfig('embed_token=or-key\ntoken=chat-key\nllm_model=a/one\nllm_model_batch=b/many\n');
  assert.equal(config.llm.token, 'chat-key');
  assert.equal(config.llm.model, 'a/one');
  assert.equal(config.llm.batchModel, 'b/many');
});

test('an empty value in the env file is a missing value, so the default applies', () => {
  const config = loadConfig('embed_token=or-key\nAPI_Endpoint=\ntoken=\nllm_model=\nllm_model_batch=\nembed_model=\nPORT=\n');
  assert.equal(config.llm.endpoint, 'https://openrouter.ai/api/v1');
  assert.equal(config.llm.token, 'or-key');
  assert.equal(config.llm.model, 'qwen/qwen4-35b-a3b');
  assert.equal(config.llm.batchModel, 'qwen/qwen4-35b-a3b');
  assert.equal(config.embed.model, 'baai/bge-m3');
  assert.equal(config.port, 8100);
});
