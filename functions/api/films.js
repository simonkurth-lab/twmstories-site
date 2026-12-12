// Cloudflare Pages Function  →  GET /api/films
// Reads your Vimeo library server-side (token never reaches the browser) and returns
// a clean film list for /films/. No build step: Pages picks up /functions automatically.
//
// Environment variables (Cloudflare Pages → Settings → Variables and Secrets):
//   VIMEO_TOKEN        (secret)  Vimeo personal access token, scopes: public private
//   VIMEO_FOLDER_ID    folder (project) ID that holds the website films   — OR —
//   VIMEO_SHOWCASE_ID  showcase (album) ID
//
// How a Vimeo video becomes a film card:
//   Title        → video title
//   Description  → optional first lines "Couple: Sasha & Mike" and "Venue: Dos Pueblos Ranch";
//                  everything after those lines is the blurb
//   Tags         → REQUIRED: "weddings" | "seniors" | "events" (untagged videos are never shown)
//                  "films" | "first48" | "reels" choose the shelf; "featured" makes it the hero.
//                  No shelf tag? vertical video → reels, ≤ 90 s → first48, otherwise films.
//   Year/length  → from Vimeo's publish date and duration
//   Thumbnail    → Vimeo's poster frame (change it in Vimeo to change the card)

const SHELVES = ['films', 'first48', 'reels'];
const SECTIONS = ['weddings', 'seniors', 'events'];

export async function onRequestGet({ env }) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600',
  };
  const send = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });

  const source = env.VIMEO_FOLDER_ID
    ? `/me/projects/${encodeURIComponent(env.VIMEO_FOLDER_ID)}/videos`
    : env.VIMEO_SHOWCASE_ID
      ? `/me/albums/${encodeURIComponent(env.VIMEO_SHOWCASE_ID)}/videos`
      : null;

  if (!env.VIMEO_TOKEN || !source) {
    // Not configured yet → page falls back to the sample list baked into the HTML.
    return send({ configured: false, films: [] });
  }

  const fields = 'uri,name,description,duration,release_time,link,width,height,tags.name,pictures.sizes,privacy.view,privacy.embed,status';
  const films = [];
  let url = `https://api.vimeo.com${source}?per_page=100&sort=manual&fields=${fields}`;

  try {
    for (let page = 0; url && page < 5; page++) {
      const r = await fetch(url, {
        headers: { Authorization: `bearer ${env.VIMEO_TOKEN}`, Accept: 'application/vnd.vimeo.*+json;version=3.4' },
      });
      if (!r.ok) return send({ configured: true, error: `Vimeo API ${r.status}`, films: [] }, 502);
      const j = await r.json();
      for (const v of j.data || []) {
        const film = toFilm(v);
        if (film) films.push(film);
      }
      url = j.paging && j.paging.next ? `https://api.vimeo.com${j.paging.next}` : null;
    }
  } catch (e) {
    return send({ configured: true, error: 'Vimeo unreachable', films: [] }, 502);
  }

  uniqueSlugs(films);
  return send({ configured: true, films });
}

function toFilm(v) {
  if (v.status && v.status !== 'available') return null;
  if (v.privacy && v.privacy.embed === 'private') return null; // can't be embedded on the site anyway

  const id = String((v.uri || '').split('/').pop());
  if (!/^\d+$/.test(id)) return null;

  // Unlisted videos need the privacy hash from the link: https://vimeo.com/123456/abcdef1234
  const m = String(v.link || '').match(/vimeo\.com\/\d+\/([a-z0-9]+)/i);
  const hash = m ? m[1] : undefined;

  const tags = (v.tags || []).map((t) => String(t.name).toLowerCase().trim());
  // Opt-in only: a video appears on the site when it carries a section tag.
  const section = SECTIONS.find((s) => tags.includes(s));
  if (!section) return null;
  const vertical = v.height > v.width;
  let row = SHELVES.find((s) => tags.includes(s));
  if (!row) row = vertical ? 'reels' : v.duration <= 90 ? 'first48' : 'films';

  // Optional "Couple:" / "Venue:" lines at the top of the description
  let couple = '', venue = '';
  const body = [];
  for (const line of String(v.description || '').split(/\r?\n/)) {
    const c = line.match(/^\s*couple\s*:\s*(.+)$/i);
    const n = line.match(/^\s*venue\s*:\s*(.+)$/i);
    if (c && !body.length) couple = c[1].trim();
    else if (n && !body.length) venue = n[1].trim();
    else body.push(line);
  }

  const sizes = (v.pictures && v.pictures.sizes) || [];
  const poster = (sizes.find((s) => s.width >= 960) || sizes[sizes.length - 1] || {}).link;

  return {
    id, hash, row, section,
    slug: slugify(v.name),
    title: v.name,
    couple, venue,
    year: v.release_time ? String(new Date(v.release_time).getUTCFullYear()) : '',
    duration: fmt(v.duration),
    desc: body.join('\n').trim(),
    poster,
    tall: vertical,
    featured: tags.includes('featured'),
  };
}

function fmt(s) {
  s = Math.round(s || 0);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function slugify(s) {
  return String(s || 'film').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'film';
}
function uniqueSlugs(films) {
  const seen = {};
  for (const f of films) {
    seen[f.slug] = (seen[f.slug] || 0) + 1;
    if (seen[f.slug] > 1) f.slug += '-' + seen[f.slug];
  }
}
