// The player of a bookmark link (docs/ui-elements.md, 5.2 6b). Each service has host names, a way to read the
// video ID from the link, and the address of its embed frame. The app builds the frame address here, so the
// page script does no URL parsing. server.js allows the frame origins of this table (frame-src).

// The video ID of a YouTube link. It is 11 characters. A playlist has no ID here.
function youtubeIdOf(url) {
  let id = '';
  if (url.hostname === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
  else if (url.pathname === '/watch') id = url.searchParams.get('v') ?? '';
  else id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1] ?? '';
  return /^[A-Za-z0-9_-]{11}$/.test(id) ? { id, hash: null } : null;
}

// The privacy hash of an unlisted Vimeo video is hexadecimal, with at least 6 characters.
// This is the rule of the spec (docs/ui-elements.md, 5.2 6b).
const VIMEO_HASH = /^[0-9a-f]{6,}$/i;

// The video ID and the privacy hash of a Vimeo link. The accepted forms are:
//   vimeo.com/<id>, vimeo.com/<id>/<hash>, vimeo.com/channels/<name>/<id>, vimeo.com/groups/<name>/videos/<id>,
//   player.vimeo.com/video/<id>, and a "h" query value on any of them.
// Any other path (showcase, album, event, review, and so on) gives no player.
function vimeoIdOf(url) {
  const parts = url.pathname.split('/').filter(Boolean);
  const isPlayer = url.hostname.toLowerCase() === 'player.vimeo.com';
  let id = '';
  // An empty h value is no hash. With more than one h value, the first one that is not empty is the hash.
  let hash = url.searchParams.getAll('h').find(Boolean) ?? null;
  if (isPlayer) {
    if (parts.length === 2 && parts[0] === 'video') id = parts[1];
  } else if (parts.length === 1) id = parts[0];
  else if (parts.length === 2) { id = parts[0]; hash = parts[1]; }
  else if (parts.length === 3 && parts[0] === 'channels') id = parts[2];
  else if (parts.length === 4 && parts[0] === 'groups' && parts[2] === 'videos') id = parts[3];
  if (!/^\d+$/.test(id)) return null;
  // A hash that is present but not hexadecimal gives no player: the frame would show another video, or none.
  if (hash !== null && !VIMEO_HASH.test(hash)) return null;
  return { id, hash };
}

const SERVICES = [
  {
    name: 'youtube',
    domains: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
    idOf: youtubeIdOf,
    frame: (id) => `https://www.youtube-nocookie.com/embed/${id}`,
    origin: 'https://www.youtube-nocookie.com',
  },
  {
    name: 'vimeo',
    // Exact hosts only: a subdomain such as help.vimeo.com is not the video service.
    hosts: ['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'],
    idOf: vimeoIdOf,
    frame: (id, hash) => `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ''}`,
    origin: 'https://player.vimeo.com',
  },
];

// The origins that the frames may load from. server.js puts them in frame-src.
export const FRAME_ORIGINS = SERVICES.map((s) => s.origin);

// True when the host is the domain or a subdomain of it. "example.youtube.com.evil" is not a subdomain.
function onDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

// The player of a link: { service, id, src } for a link to a video of a known service, or null.
export function playerOf(link) {
  let url;
  try {
    url = new URL(link ?? '');
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  for (const s of SERVICES) {
    const inService = s.hosts ? s.hosts.includes(host) : s.domains.some((d) => onDomain(host, d));
    if (!inService) continue;
    const video = s.idOf(url);
    return video ? { service: s.name, id: video.id, src: s.frame(video.id, video.hash) } : null;
  }
  return null;
}
