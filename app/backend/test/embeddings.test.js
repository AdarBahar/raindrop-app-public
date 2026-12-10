import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { embed, EmbedError, embedEnabled, EmbedStopped } from '../src/embeddings.js';

// embed() with a stubbed fetch. A reply is an Error (the fetch fails), or an object with a status and a body.
// Without a body, the stub answers with one vector [n, n + 1] for each text, where n is the length of the text.
async function withStub(replies, fn, settings = {}) {
  const saved = { ...config.embed };
  const realFetch = globalThis.fetch;
  Object.assign(config.embed, { endpoint: 'http://embed.invalid', token: 'dummy', model: 'test-model', retryWaitMs: 0, rateWaitMs: 0 }, settings);
  const requests = [];
  globalThis.fetch = async (url, init) => {
    const next = replies[Math.min(requests.length, replies.length - 1)];
    const sent = JSON.parse(init.body);
    requests.push({ url, headers: init.headers, body: sent });
    if (next instanceof Error) throw next;
    const status = next.status ?? 200;
    return {
      status,
      ok: status < 400,
      text: async () => {
        if (next.brokenBody) throw new TypeError('terminated');
        if (next.text !== undefined) return next.text;
        return JSON.stringify({ data: sent.input.map((t, index) => ({ index, embedding: [t.length, t.length + 1] })) });
      },
    };
  };
  try {
    return await fn(requests);
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(config.embed, saved);
  }
}

const ok = { status: 200 };

test('embed sends the texts and the model, and returns one vector for each text', async () => {
  await withStub([ok], async (requests) => {
    const vectors = await embed(['a', 'bbb']);
    assert.deepEqual(vectors.map((v) => [...v]), [[1, 2], [3, 4]]);
    assert.ok(vectors[0] instanceof Float32Array);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'http://embed.invalid/embeddings');
    assert.equal(requests[0].headers.Authorization, 'Bearer dummy');
    assert.deepEqual(requests[0].body, { model: 'test-model', input: ['a', 'bbb'], encoding_format: 'float' });
  });
});

test('embed makes no request for an empty list', async () => {
  await withStub([ok], async (requests) => {
    assert.deepEqual(await embed([]), []);
    assert.equal(requests.length, 0);
  });
});

test('embed divides the texts into batches and keeps the order', async () => {
  await withStub([ok], async (requests) => {
    const vectors = await embed(['a', 'bb', 'ccc', 'dddd', 'eeeee']);
    assert.deepEqual(requests.map((r) => r.body.input), [['a', 'bb'], ['ccc', 'dddd'], ['eeeee']]);
    assert.deepEqual(vectors.map((v) => v[0]), [1, 2, 3, 4, 5]);
  }, { batch: 2 });
});

test('embed cuts a long text and sends a space for an empty text', async () => {
  await withStub([ok], async (requests) => {
    await embed(['abcdefgh', '', null]);
    assert.deepEqual(requests[0].body.input, ['abcd', ' ', ' ']);
  }, { textLength: 4 });
});

// Review round 1 of PR #153: a cut at the limit must not leave half of an emoji.
test('embed does not divide an emoji when it cuts a text', async () => {
  await withStub([ok], async (requests) => {
    await embed(['abc🙂def', 'ab🙂def', 'abc🙂']);
    assert.deepEqual(requests[0].body.input, ['abc', 'ab🙂', 'abc']);
  }, { textLength: 4 });
});

// Review round 1 of PR #153: a bad index is an error. It is not replaced by the position of the row.
test('embed refuses an answer with an index that is not a whole number', async () => {
  const answers = [
    [{ index: '1', embedding: [2, 2] }, { index: '0', embedding: [1, 1] }],
    [{ index: 1, embedding: [2, 2] }, { embedding: [1, 1] }],
    [{ index: 0.5, embedding: [2, 2] }, { index: 1, embedding: [1, 1] }],
    [{ index: null, embedding: [2, 2] }, { index: 1, embedding: [1, 1] }],
  ];
  for (const data of answers) {
    await withStub([{ text: JSON.stringify({ data }) }], async () => {
      await assert.rejects(embed(['x', 'y']), /wrong index/);
    });
  }
});

test('embed accepts an answer with no index field, in the order of the texts', async () => {
  const text = JSON.stringify({ data: [{ embedding: [1, 1] }, { embedding: [2, 2] }] });
  await withStub([{ text }], async () => {
    assert.deepEqual((await embed(['x', 'y'])).map((v) => [...v]), [[1, 1], [2, 2]]);
  });
});

test('embed puts the vectors in the order of the index field', async () => {
  const text = JSON.stringify({ data: [{ index: 1, embedding: [2, 2] }, { index: 0, embedding: [1, 1] }] });
  await withStub([{ text }], async () => {
    assert.deepEqual((await embed(['x', 'y'])).map((v) => [...v]), [[1, 1], [2, 2]]);
  });
});

test('embed is off without a token', async () => {
  await withStub([ok], async (requests) => {
    assert.equal(embedEnabled(), false);
    await assert.rejects(embed(['x']), /embed_token is missing/);
    assert.equal(requests.length, 0);
  }, { token: '' });
});

test('embed retries a connection failure, a 503, a 429 and an interrupted body', async () => {
  for (const first of [new TypeError('fetch failed'), { status: 503, text: 'busy' }, { status: 429, text: 'slow' }, { brokenBody: true }]) {
    await withStub([first, ok], async (requests) => {
      assert.equal((await embed(['x'])).length, 1);
      assert.equal(requests.length, 2);
    });
  }
});

test('embed gives up after 4 tries and names the error', async () => {
  await withStub([new TypeError('fetch failed')], async (requests) => {
    await assert.rejects(embed(['x']), /fetch failed/);
    assert.equal(requests.length, 4);
  });
  await withStub([{ status: 503, text: 'busy' }], async (requests) => {
    await assert.rejects(embed(['x']), /Embeddings request failed with 503: busy/);
    assert.equal(requests.length, 4);
  });
  await withStub([{ status: 429, text: 'slow' }], async (requests) => {
    await assert.rejects(embed(['x']), /Embeddings request failed with 429/);
    assert.equal(requests.length, 4);
  });
});

test('embed does not retry a timeout or a 400 error', async () => {
  const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  await withStub([timeout, ok], async (requests) => {
    await assert.rejects(embed(['x']), /timeout/);
    assert.equal(requests.length, 1);
  });
  await withStub([{ status: 400, text: 'bad request' }, ok], async (requests) => {
    await assert.rejects(embed(['x']), /Embeddings request failed with 400: bad request/);
    assert.equal(requests.length, 1);
  });
});

test('embed refuses a bad answer', async () => {
  const bad = [
    [{ error: { message: 'no credits' } }, /Embeddings request failed: no credits/],
    [{ data: [{ index: 0, embedding: [1] }] }, /must have 2 vectors/],
    [{ data: [{ index: 0, embedding: [1] }, { index: 0, embedding: [1] }] }, /wrong index/],
    [{ data: [{ index: 0, embedding: [1] }, { index: 1, embedding: ['a'] }] }, /not a list of numbers/],
    [{ data: [{ index: 0, embedding: [1] }, { index: 1, embedding: [] }] }, /not a list of numbers/],
    [{ data: [{ index: 0, embedding: [1] }, { index: 1, embedding: [1, 2] }] }, /different lengths/],
  ];
  for (const [body, message] of bad) {
    await withStub([{ text: JSON.stringify(body) }], async () => {
      await assert.rejects(embed(['x', 'y']), message);
    });
  }
});

// Review round 1 of PR #155: the caller can stop a request before each try, also before a retry.
test('embed asks keepGoing before each try and stops without a second request', async () => {
  await withStub([{ status: 503, text: 'busy' }, ok], async (requests) => {
    let asked = 0;
    const keepGoing = () => (asked += 1) === 1; // true for the first try only
    await assert.rejects(embed(['x'], { keepGoing }), EmbedStopped);
    assert.equal(requests.length, 1);
    assert.equal(asked, 2);
  });
  await withStub([ok], async (requests) => {
    await assert.rejects(embed(['x'], { keepGoing: () => false }), EmbedStopped);
    assert.equal(requests.length, 0);
  });
});

test('an error answer of the endpoint is an EmbedError with the status', async () => {
  await withStub([{ status: 400, text: 'bad' }], async () => {
    await assert.rejects(embed(['x']), (err) => err instanceof EmbedError && err.status === 400);
  });
  await withStub([{ text: JSON.stringify({ error: { message: 'no credits' } }) }], async () => {
    await assert.rejects(embed(['x']), (err) => err instanceof EmbedError && err.status === 200);
  });
});

test('embed with one try does not send the texts again after a failure', async () => {
  await withStub([{ status: 500, text: 'down' }, ok], async (requests) => {
    await assert.rejects(embed(['a'], { tries: 1, timeoutMs: 1000 }), EmbedError);
    assert.equal(requests.length, 1);
  });
  await withStub([{ status: 429, text: 'slow' }, ok], async (requests) => {
    await assert.rejects(embed(['a'], { tries: 1 }), EmbedError);
    assert.equal(requests.length, 1);
  });
});
