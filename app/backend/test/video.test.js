// The player of a bookmark link (app/backend/src/video.js, docs/ui-elements.md, 5.2 6b).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { playerOf, FRAME_ORIGINS } from '../src/video.js';

const YT = 'dQw4w9WgXcQ';

describe('the player of a link', () => {
  test('each form of a YouTube video link gives the YouTube frame', () => {
    for (const link of [
      `https://www.youtube.com/watch?v=${YT}`,
      `https://www.youtube.com/watch?feature=share&v=${YT}`,
      `https://youtu.be/${YT}?si=abc`,
      `https://m.youtube.com/shorts/${YT}`,
      `https://music.youtube.com/watch?v=${YT}`,
      `https://www.youtube.com/embed/${YT}`,
      `https://www.youtube.com/live/${YT}`,
      `https://www.youtube.com/v/${YT}`,
      `https://www.youtube-nocookie.com/embed/${YT}`,
      `HTTPS://WWW.YOUTUBE.COM/watch?v=${YT}`,
    ]) {
      assert.deepEqual(playerOf(link), { service: 'youtube', id: YT, src: `https://www.youtube-nocookie.com/embed/${YT}` }, link);
    }
  });

  test('a YouTube link needs an 11 character ID, and a playlist has no player', () => {
    assert.equal(playerOf('https://www.youtube.com/watch?v=dQw4w9WgX'), null);
    assert.equal(playerOf('https://www.youtube.com/watch?v=dQw4w9WgXcQQ'), null);
    assert.equal(playerOf('https://www.youtube.com/watch?v=dQw4w9Wg<cQ'), null);
    assert.equal(playerOf('https://www.youtube.com/playlist?list=PL123'), null);
    assert.equal(playerOf('https://www.youtube.com/watch'), null);
  });

  test('a Vimeo link gives the Vimeo frame, with the number of the video', () => {
    assert.deepEqual(playerOf('https://vimeo.com/76979871'), { service: 'vimeo', id: '76979871', src: 'https://player.vimeo.com/video/76979871' });
    assert.deepEqual(playerOf('https://vimeo.com/channels/staffpicks/76979871'), { service: 'vimeo', id: '76979871', src: 'https://player.vimeo.com/video/76979871' });
    assert.equal(playerOf('https://vimeo.com/channels/staffpicks'), null);
  });

  test('a Vimeo showcase, album, event or review link gives no player', () => {
    assert.equal(playerOf('https://vimeo.com/showcase/1234567'), null);
    assert.equal(playerOf('https://vimeo.com/album/2345678'), null);
    assert.equal(playerOf('https://vimeo.com/event/3456789'), null);
    assert.equal(playerOf('https://vimeo.com/123456789/review/987654321/abcdef12'), null);
  });

  test('an unlisted Vimeo video keeps its privacy hash, from the path or the h query value', () => {
    const src = 'https://player.vimeo.com/video/76979871?h=abcdef1234';
    assert.deepEqual(playerOf('https://vimeo.com/76979871/abcdef1234'), { service: 'vimeo', id: '76979871', src });
    assert.deepEqual(playerOf('https://vimeo.com/76979871?h=abcdef1234'), { service: 'vimeo', id: '76979871', src });
    assert.deepEqual(playerOf('https://player.vimeo.com/video/76979871?h=abcdef1234'), { service: 'vimeo', id: '76979871', src });
  });

  test('a Vimeo hash that is not hexadecimal gives no player', () => {
    assert.equal(playerOf('https://vimeo.com/76979871/not-a-hash'), null);
    assert.equal(playerOf('https://vimeo.com/76979871?h=zzzzzz'), null);
  });

  test('a Vimeo hash shorter than 6 characters gives no player', () => {
    assert.equal(playerOf('https://vimeo.com/76979871/abcde'), null);
    assert.equal(playerOf('https://vimeo.com/76979871?h=abcde'), null);
  });

  test('with more than one h value, the first one that is not empty is the hash', () => {
    assert.deepEqual(playerOf('https://vimeo.com/76979871?h=&h=abcdef1234'), {
      service: 'vimeo', id: '76979871', src: 'https://player.vimeo.com/video/76979871?h=abcdef1234',
    });
  });

  test('an empty h value is no hash: the link still gives a player', () => {
    assert.deepEqual(playerOf('https://vimeo.com/76979871?h='), { service: 'vimeo', id: '76979871', src: 'https://player.vimeo.com/video/76979871' });
  });

  test('only the Vimeo hosts give a Vimeo player, not their subdomains', () => {
    assert.equal(playerOf('https://help.vimeo.com/76979871'), null);
    assert.equal(playerOf('https://developer.vimeo.com/76979871'), null);
    assert.equal(playerOf('https://www.vimeo.com/76979871').service, 'vimeo');
  });

  test('Dailymotion and X links give no player', () => {
    assert.equal(playerOf('https://www.dailymotion.com/video/x7tgad0'), null);
    assert.equal(playerOf('https://x.com/MengTo/status/2078319170249425059'), null);
  });

  test('a host that only ends like a service domain gives no player', () => {
    assert.equal(playerOf(`https://www.youtube.com.evil.com/watch?v=${YT}`), null);
    assert.equal(playerOf('https://notvimeo.com/76979871'), null);
    assert.equal(playerOf(`https://evil-youtu.be/${YT}`), null);
  });

  test('a link that is not http or https, or not a URL, gives no player', () => {
    assert.equal(playerOf(`javascript:alert("${YT}")`), null);
    assert.equal(playerOf(`ftp://www.youtube.com/watch?v=${YT}`), null);
    assert.equal(playerOf('not a url'), null);
    assert.equal(playerOf(''), null);
    assert.equal(playerOf(null), null);
  });

  test('the frame origins are the ones of the services', () => {
    assert.deepEqual(FRAME_ORIGINS, ['https://www.youtube-nocookie.com', 'https://player.vimeo.com']);
  });
});
