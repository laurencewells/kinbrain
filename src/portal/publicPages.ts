import { DEFAULT_APP_NAME } from "../brand";
import { FAVICON_LINK } from "./favicon";
/**
 * Public, unauthenticated HTML pages served at `GET /`, `GET /privacy`, and `GET /terms`
 * on the household's own domain. Kept intentionally lightweight and static.
 */

export interface PublicPageOptions {
  /** Brand/app name (from `APP_NAME` env var; defaults to `DEFAULT_APP_NAME`). */
  appName?: string;
  /** Optional host/operator name (from `OPERATOR_NAME` env var). */
  operatorName?: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const BASE_STYLES = `
  :root {
    --bg: #f5f9fc;
    --panel: #ffffff;
    --line: #d9e7f1;
    --ink: #0f2233;
    --muted: #4b5d6b;
    --ice: #4aa8e0;
    --deep: #1d6fa8;
    --deep-hover: #165a8a;
    --on-deep: #ffffff;
    --soft: #e6f3fb;
    --coral: #f26b5b;
    --sun: #f5c044;
    --mint: #5cc29a;
    --ok: #1f7a4d;
    --err: #b3261e;
    --radius: 20px;
    --shadow: 0 10px 30px rgba(15, 34, 51, 0.08);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0d1620;
      --panel: #15212d;
      --line: #22344a;
      --ink: #e8f0f6;
      --muted: #a3b4c2;
      --deep: #4aa8e0;
      --deep-hover: #6bbbe9;
      --on-deep: #06141f;
      --soft: #132536;
      --ok: #7fd4a8;
      --err: #ff8a80;
      --shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 17px/1.6 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  a { color: var(--deep); font-weight: 600; text-decoration: none; }
  a:hover { text-decoration: underline; }
  img, svg { display: block; max-width: 100%; }
  h1, h2, h3 { line-height: 1.15; letter-spacing: -0.02em; }
  h1 { font-size: clamp(2.3rem, 7vw, 3.5rem); margin: 0.6rem 0 1rem; }
  h2 { font-size: clamp(1.6rem, 4.5vw, 2.2rem); margin: 0 0 0.7rem; }
  h3 { font-size: 1.2rem; margin: 0 0 0.4rem; }
  p { margin: 0 0 1rem; }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 0 20px; }
  .nav { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 0; }
  .brand { display: inline-flex; align-items: center; gap: 10px; color: var(--ink); font-weight: 700; font-size: 1.15rem; }
  .brand:hover { text-decoration: none; }
  .brand svg { width: 36px; height: 36px; }
  .btn {
    display: inline-block;
    background: var(--deep);
    color: var(--on-deep);
    font: inherit;
    font-weight: 700;
    padding: 0.8rem 1.4rem;
    border: 0;
    border-radius: 999px;
    cursor: pointer;
    box-shadow: 0 6px 16px rgba(29, 111, 168, 0.25);
  }
  .btn:hover { background: var(--deep-hover); text-decoration: none; }
  .btn:focus-visible, input:focus-visible { outline: 3px solid var(--sun); outline-offset: 3px; }
  .btn.ghost { background: transparent; color: var(--deep); box-shadow: none; border: 2px solid var(--line); padding: 0.45rem 1rem; font-size: 0.95rem; }
  .tag {
    display: inline-block;
    background: var(--soft);
    color: var(--deep);
    border-radius: 999px;
    padding: 0.2rem 0.8rem;
    font-size: 0.88rem;
    font-weight: 700;
  }
  .small { font-size: 0.92rem; color: var(--muted); }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 1.4rem; box-shadow: var(--shadow); }
  main { display: block; }
  footer { border-top: 1px solid var(--line); margin-top: 4rem; }
  .footer-inner { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; padding: 1.5rem 0 2.5rem; color: var(--muted); font-size: 0.92rem; }
  .footer-links { display: flex; flex-wrap: wrap; gap: 18px; }
  .prose { max-width: 760px; margin: 1rem auto 0; }
  .prose h1 { font-size: 2rem; margin-top: 0; }
  .prose h2 { font-size: 1.15rem; margin-top: 1.8rem; }
  .prose p, .prose li { color: var(--muted); }
`;

const LANDING_STYLES = `
  .hero { background: linear-gradient(180deg, var(--soft), var(--bg)); overflow: hidden; }
  .hero-grid { display: grid; gap: 2rem; align-items: center; padding: 1.5rem 0 3rem; }
  .lede { font-size: 1.15rem; color: var(--muted); max-width: 34rem; }
  .hero .small { margin-top: 0.9rem; }
  .art { max-width: 320px; width: 100%; margin: 0 auto; }
  @media (min-width: 800px) { .art { max-width: 420px; } }
  section { padding: 4rem 0 0; }
  .steps { display: grid; gap: 1rem; margin-top: 1.4rem; }
  .num {
    display: inline-grid; place-items: center;
    width: 2.3rem; height: 2.3rem; border-radius: 50%;
    background: var(--deep); color: var(--on-deep); font-weight: 700; margin-bottom: 0.7rem;
  }
  .step p { margin: 0; color: var(--muted); }
  .feature { display: grid; gap: 2rem; align-items: center; padding: 2rem 0; }
  .feature .copy { max-width: 31rem; }
  .feature .copy p { color: var(--muted); }
  .phone {
    width: 284px; margin: 0 auto;
    background: #0f2233; padding: 9px; border-radius: 40px;
    box-shadow: 0 24px 50px rgba(15, 34, 51, 0.22);
  }
  .phone img { width: 266px; height: auto; aspect-ratio: 390 / 844; border-radius: 32px; background: #dfe9f1; }
  .promise { display: grid; gap: 1rem; margin-top: 1.4rem; }
  .promise p { margin: 0; color: var(--muted); }
  .promise .dot { width: 14px; height: 14px; border-radius: 50%; margin-bottom: 0.8rem; }
  @media (min-width: 800px) {
    .hero-grid { grid-template-columns: 1.15fr 1fr; padding-bottom: 4rem; }
    .steps, .promise { grid-template-columns: repeat(3, 1fr); }
    .feature { grid-template-columns: 1fr 1fr; }
    .feature.flip .copy { order: 2; }
  }
`;

/** The Kinbrain logo (half a brain whose edge is the K), inline so the page needs no extra request. */
const LOGO_SVG = `<svg viewBox="0 0 100 100" aria-hidden="true">
  <defs><linearGradient id="logo-ice" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4AA8E0"/><stop offset="1" stop-color="#1D6FA8"/></linearGradient></defs>
  <rect x="8" y="8" width="84" height="84" rx="24" fill="url(#logo-ice)"/>
  <g transform="translate(2.5 -1)" stroke="#FFFFFF" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M47 22 C37 18 25 23 24 33 C15 37 14 51 21 56 C17 66 25 77 36 75 C39 81 47 81 47 81" stroke-width="6"/><path d="M30 40 C35 38 39 42 37 47 M27 59 C32 56 37 60 36 65 M40 28 C42 32 41 34 38 35" stroke-width="3.6" stroke-opacity=".6"/><path d="M47 22 V81 M49 52 L74 27 M49 52 L75 78" stroke-width="7.5"/><circle cx="74" cy="27" r="6" fill="#FFFFFF" stroke="none"/><circle cx="75" cy="78" r="6" fill="#FFFFFF" stroke="none"/></g>
</svg>`;

/**
 * Hero illustration: a refrigerator door covered in the things Kinbrain replaces (a school letter,
 * a to-do note, a calendar page, a child's drawing), held up with magnets.
 */
const HERO_ART = `<svg class="art" viewBox="0 0 400 540" role="img" aria-label="A refrigerator door covered in a school letter, a to-do list, a calendar page and a child's drawing, held on with magnets">
  <defs>
    <linearGradient id="door" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f4faff"/><stop offset="1" stop-color="#d3e8f6"/>
    </linearGradient>
    <linearGradient id="ice" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#4AA8E0"/><stop offset="1" stop-color="#1D6FA8"/>
    </linearGradient>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#0f2233" flood-opacity=".18"/>
    </filter>
    <path id="spark" d="M0 -10 Q1.6 -1.6 10 0 Q1.6 1.6 0 10 Q-1.6 1.6 -10 0 Q-1.6 -1.6 0 -10 Z"/>
  </defs>

  <!-- floor shadow and feet -->
  <ellipse cx="200" cy="522" rx="150" ry="10" fill="#0f2233" opacity=".12"/>
  <rect x="78" y="500" width="34" height="16" rx="5" fill="#1D6FA8"/>
  <rect x="288" y="500" width="34" height="16" rx="5" fill="#1D6FA8"/>

  <!-- body: freezer on top, refrigerator below -->
  <rect x="50" y="20" width="300" height="488" rx="34" fill="url(#door)" stroke="#1D6FA8" stroke-width="5"/>
  <line x1="52" y1="168" x2="348" y2="168" stroke="#1D6FA8" stroke-width="5"/>
  <rect x="322" y="60" width="11" height="78" rx="5.5" fill="url(#ice)"/>
  <rect x="322" y="200" width="11" height="130" rx="5.5" fill="url(#ice)"/>

  <!-- freezer: calendar page -->
  <g transform="rotate(-4 130 95)" filter="url(#drop)">
    <rect x="76" y="46" width="112" height="96" rx="6" fill="#fff"/>
    <rect x="76" y="46" width="112" height="24" rx="6" fill="#1D6FA8"/>
    <rect x="76" y="62" width="112" height="8" fill="#1D6FA8"/>
    <text x="132" y="63" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#fff">DECEMBER</text>
    <g fill="#9fb6c8">
      <rect x="86" y="80" width="10" height="8" rx="2"/><rect x="100" y="80" width="10" height="8" rx="2"/><rect x="114" y="80" width="10" height="8" rx="2"/><rect x="128" y="80" width="10" height="8" rx="2"/><rect x="142" y="80" width="10" height="8" rx="2"/><rect x="156" y="80" width="10" height="8" rx="2"/><rect x="170" y="80" width="10" height="8" rx="2"/>
      <rect x="86" y="96" width="10" height="8" rx="2"/><rect x="100" y="96" width="10" height="8" rx="2"/><rect x="128" y="96" width="10" height="8" rx="2"/><rect x="142" y="96" width="10" height="8" rx="2"/><rect x="156" y="96" width="10" height="8" rx="2"/><rect x="170" y="96" width="10" height="8" rx="2"/>
      <rect x="86" y="112" width="10" height="8" rx="2"/><rect x="100" y="112" width="10" height="8" rx="2"/><rect x="114" y="112" width="10" height="8" rx="2"/><rect x="128" y="112" width="10" height="8" rx="2"/><rect x="142" y="112" width="10" height="8" rx="2"/><rect x="170" y="112" width="10" height="8" rx="2"/>
    </g>
    <rect x="114" y="96" width="10" height="8" rx="2" fill="#f26b5b"/>
    <circle cx="161" cy="116" r="9" fill="none" stroke="#f26b5b" stroke-width="2.5"/>
    <circle cx="132" cy="44" r="8" fill="#f5c044" stroke="#c99a1e" stroke-width="1.5"/>
  </g>

  <!-- freezer: child's drawing -->
  <g transform="rotate(5 250 95)" filter="url(#drop)">
    <rect x="205" y="48" width="96" height="88" rx="4" fill="#fffdf6"/>
    <circle cx="281" cy="68" r="10" fill="#f5c044"/>
    <path d="M222 120 V96 L244 78 L266 96 V120 Z" fill="none" stroke="#f26b5b" stroke-width="3" stroke-linejoin="round"/>
    <rect x="238" y="104" width="12" height="16" fill="#4AA8E0"/>
    <path d="M208 128 Q230 122 255 128 T300 126" fill="none" stroke="#5cc29a" stroke-width="3" stroke-linecap="round"/>
    <circle cx="253" cy="47" r="8" fill="#5cc29a" stroke="#3a9a74" stroke-width="1.5"/>
  </g>

  <!-- door: school letter -->
  <g transform="rotate(-3 140 300)" filter="url(#drop)">
    <rect x="74" y="200" width="138" height="186" rx="5" fill="#fff"/>
    <rect x="88" y="216" width="40" height="8" rx="4" fill="#1D6FA8"/>
    <text x="88" y="246" font-family="system-ui, sans-serif" font-size="12" font-weight="700" fill="#0f2233">Year 4 trip</text>
    <text x="88" y="262" font-family="system-ui, sans-serif" font-size="10" fill="#4b5d6b">Science Museum</text>
    <g fill="#c7d6e2">
      <rect x="88" y="276" width="108" height="5" rx="2.5"/><rect x="88" y="288" width="96" height="5" rx="2.5"/><rect x="88" y="300" width="104" height="5" rx="2.5"/><rect x="88" y="312" width="70" height="5" rx="2.5"/>
    </g>
    <rect x="88" y="328" width="108" height="22" rx="4" fill="#fdecea"/>
    <text x="94" y="343" font-family="system-ui, sans-serif" font-size="10" font-weight="700" fill="#b3261e">Consent form by Mon</text>
    <path d="M88 368 h40" stroke="#9fb6c8" stroke-width="1.5"/>
    <circle cx="143" cy="200" r="10" fill="#f26b5b" stroke="#c94b3d" stroke-width="1.5"/>
  </g>

  <!-- door: to-do sticky note -->
  <g transform="rotate(6 268 280)" filter="url(#drop)">
    <rect x="222" y="214" width="96" height="112" rx="3" fill="#ffe28a"/>
    <text x="234" y="238" font-family="system-ui, sans-serif" font-size="12" font-weight="700" fill="#5b4a12">To do</text>
    <g fill="none" stroke="#5b4a12" stroke-width="1.8">
      <rect x="234" y="250" width="10" height="10" rx="2"/><rect x="234" y="272" width="10" height="10" rx="2"/><rect x="234" y="294" width="10" height="10" rx="2"/>
    </g>
    <path d="M236 255 l3 3 l6 -7" fill="none" stroke="#1f7a4d" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <g fill="#c9a94a">
      <rect x="250" y="252" width="52" height="5" rx="2.5"/><rect x="250" y="274" width="44" height="5" rx="2.5"/><rect x="250" y="296" width="56" height="5" rx="2.5"/>
    </g>
    <circle cx="270" cy="214" r="8" fill="#4AA8E0" stroke="#1D6FA8" stroke-width="1.5"/>
  </g>

  <!-- door: a few magnets -->
  <g filter="url(#drop)">
    <rect x="236" y="400" width="44" height="44" rx="13" fill="url(#ice)"/>
    <path d="M251 432 V412 H265 M251 422 H262" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M305 404 l7 14 15 2 -11 10 3 15 -14 -7 -14 7 3 -15 -11 -10 15 -2 z" fill="#f5c044" stroke="#c99a1e" stroke-width="1.5" stroke-linejoin="round"/>
    <circle cx="272" cy="474" r="13" fill="#5cc29a" stroke="#3a9a74" stroke-width="1.5"/>
  </g>

  <!-- chat bubble: the assistant's reply about the letter -->
  <g filter="url(#drop)">
    <path d="M8 452 h196 a14 14 0 0 1 14 14 v28 a14 14 0 0 1 -14 14 h-170 l-14 14 v-14 h-12 a14 14 0 0 1 -14 -14 v-28 a14 14 0 0 1 14 -14 z" fill="#1D6FA8" transform="translate(-6 -10)"/>
    <text x="16" y="470" font-family="system-ui, sans-serif" font-size="12.5" font-weight="700" fill="#fff">Trip added: Fri 15 Jan.</text>
    <text x="16" y="488" font-family="system-ui, sans-serif" font-size="12.5" fill="#e6f3fb">Consent form due Mon 11.</text>
  </g>

  <!-- sparkles, as on the logo -->
  <g fill="#4AA8E0">
    <use href="#spark" transform="translate(372 52) scale(0.9)"/>
    <use href="#spark" transform="translate(30 120) scale(0.6)" opacity=".8"/>
    <use href="#spark" transform="translate(380 330) scale(0.5)" opacity=".7"/>
  </g>
</svg>`;

function renderShell(
  title: string,
  description: string,
  body: string,
  host: string,
  brand: string,
  opts: { extraStyles?: string; head?: string; ownHeader?: boolean } = {}
): string {
  const site = escapeHost(host);
  return `<!doctype html>
<html lang="en">
<head>
${FAVICON_LINK}
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
  <meta name="description" content="${description}" />
  <meta name="theme-color" content="#1d6fa8" />
${opts.head ?? ""}
  <style>${BASE_STYLES}${opts.extraStyles ?? ""}</style>
</head>
<body>
  ${opts.ownHeader ? "" : `<header class="wrap"><nav class="nav" aria-label="Primary"><a class="brand" href="/">${LOGO_SVG}<span>${brand}</span></a><a class="btn ghost" href="/app/">Sign in</a></nav></header>`}
  ${body}
  <footer>
    <div class="wrap footer-inner">
      <span>${brand}${site !== "localhost" ? ` &middot; ${site}` : ""}</span>
      <div class="footer-links">
        <a href="/privacy">Privacy policy</a>
        <a href="/terms">Terms of service</a>
        <a href="/app/">Sign in</a>
      </div>
    </div>
  </footer>
</body>
</html>`;
}

interface Feature {
  tag: string;
  title: string;
  text: string;
  shot: string;
  alt: string;
}

const FEATURES: Feature[] = [
  {
    tag: "Just message it",
    title: "Talk to it like another adult in the house",
    text: "Use Telegram, email or the app. Forward the school letter, send a photo of the dentist's card, or say “Sam has football on Saturdays”. Small changes happen straight away with an Undo. Anything that matters, like a cancellation or money, waits for you to tap Confirm.",
    shot: "chat-light",
    alt: "Chat: asks to add a school trip and moves a swimming lesson",
  },
  {
    tag: "Family calendar",
    title: "One calendar that knows whose day it is",
    text: "Events, routines and deadlines, with who's going, who's driving and what to bring. “I'm in London tomorrow” goes on your day; “the whole family” goes on everyone's. Subscribe from Apple or Google Calendar and it keeps itself up to date.",
    shot: "calendar-light",
    alt: "The family calendar for December with a weekly swimming lesson",
  },
  {
    tag: "To-dos & shopping",
    title: "Lists that keep themselves in order",
    text: "Personal and shared to-dos, and chores that roll forward when they're done. The shopping list sorts itself by aisle, so “we're out of oat milk” from anyone ends up in the right place.",
    shot: "shopping-light",
    alt: "The shopping list grouped into produce, bakery, dairy and more",
  },
  {
    tag: "Morning briefing",
    title: "Everyone's day, at 07:30",
    text: "Each person gets their own briefing: what they're doing today, what they need to take, what the rest of the family is up to, overdue to-dos and renewals coming up.",
    shot: "briefing-light",
    alt: "A preview of Sarah's morning briefing",
  },
  {
    tag: "Tidy up",
    title: "It tidies up after itself",
    text: "Overnight it looks for duplicates, gaps and things that have gone stale. It fixes the obvious ones and asks you about the rest, one quick question at a time.",
    shot: "tidy-light",
    alt: "Tidy up asks whether Gran and Granny Pat are the same person",
  },
  {
    tag: "Family memory",
    title: "Remembers what you'd forget",
    text: "People, pets, places, cars, accounts and documents, all linked up in the background. Ask “who was the plumber we used last year?” or “when's the car's MOT?” and it tells you, or says it doesn't know.",
    shot: "brain-light",
    alt: "Everything the family brain knows about: Biscuit the dog, the boiler, car insurance and family members",
  },
];

function renderFeatures(): string {
  return FEATURES.map(
    (f, i) => `
        <div class="feature${i % 2 ? " flip" : ""}">
          <div class="copy">
            <span class="tag">${f.tag}</span>
            <h2>${f.title}</h2>
            <p>${f.text}</p>
          </div>
          <div class="phone"><img src="/img/shot-${f.shot}.png" alt="${f.alt}" width="390" height="844"${i ? ' loading="lazy"' : ""} /></div>
        </div>`
  ).join("");
}

export function renderPublicLandingHtml(host = "localhost", opts: PublicPageOptions = {}): string {
  const site = escapeHost(host);
  const brand = escapeHtml(opts.appName?.trim() || DEFAULT_APP_NAME);
  const cta = `<a class="btn" href="/app/">Open the app</a>`;
  const description = `Message it like another adult in the house. ${brand} remembers, keeps the family calendar and lists, and sends everyone a morning briefing.`;
  const head = `  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${brand}" />
  <meta property="og:title" content="${brand}: the shared family second brain" />
  <meta property="og:description" content="${description}" />
  <meta property="og:image" content="https://${site}/img/og.png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:url" content="https://${site}/" />
  <meta name="twitter:card" content="summary_large_image" />`;

  return renderShell(
    `${brand}: the shared family second brain`,
    description,
    `
  <header class="hero">
    <div class="wrap">
      <nav class="nav" aria-label="Primary">
        <a class="brand" href="/">${LOGO_SVG}<span>${brand}</span></a>
        <a class="btn ghost" href="/app/">Sign in</a>
      </nav>
      <div class="hero-grid">
        <div>
          <span class="tag">Private family assistant</span>
          <h1>The shared memory for family life.</h1>
          <p class="lede">Message ${brand} like you'd message another adult in the house. Forward the school letter, mention the boiler service, say Sam has football on Saturdays. It remembers, keeps the family calendar and lists, and sends everyone a morning briefing.</p>
          ${cta}
          <p class="small">Works in Telegram, email, and the web app on your phone or browser.</p>
        </div>
        ${HERO_ART}
      </div>
    </div>
  </header>

  <main>
    <section>
      <div class="wrap">
        <h2>How it works</h2>
        <div class="steps">
          <div class="panel step">
            <div class="num">1</div>
            <h3>Tell it things</h3>
            <p>Message it, forward emails, send photos, PDFs or voice notes. No forms, no folders.</p>
          </div>
          <div class="panel step">
            <div class="num">2</div>
            <h3>It files them away</h3>
            <p>Dates go in the calendar, jobs on the to-do list, and the details are remembered and linked.</p>
          </div>
          <div class="panel step">
            <div class="num">3</div>
            <h3>Everyone stays in the loop</h3>
            <p>Each person gets a morning briefing, and anyone can ask it what's on.</p>
          </div>
        </div>
      </div>
    </section>

    <section>
      <div class="wrap">${renderFeatures()}
      </div>
    </section>

    <section>
      <div class="wrap">
        <h2>Built to be trusted with family life</h2>
        <div class="promise">
          <div class="panel">
            <div class="dot" style="background:var(--ice)"></div>
            <h3>Your family's data stays yours</h3>
            <p>Every household has its own separate database, and files are encrypted with a key that belongs to your household alone. The host console doesn't show your data, and the app logs any host actions.</p>
          </div>
          <div class="panel">
            <div class="dot" style="background:var(--sun)"></div>
            <h3>It asks before anything that matters</h3>
            <p>Cancellations, money, merging records, or anything it's unsure about comes back to you as a Confirm first.</p>
          </div>
          <div class="panel">
            <div class="dot" style="background:var(--coral)"></div>
            <h3>No ads, no data selling</h3>
            <p>Your household's information is used to run your household's ${brand}, and nothing else.</p>
          </div>
        </div>
      </div>
    </section>
  </main>`,
    host,
    brand,
    { extraStyles: LANDING_STYLES, head, ownHeader: true }
  );
}

export function renderPrivacyPolicyHtml(host = "localhost", opts: PublicPageOptions = {}): string {
  const site = escapeHost(host);
  const brand = escapeHtml(opts.appName?.trim() || DEFAULT_APP_NAME);
  const operator = opts.operatorName?.trim()
    ? ` &middot; <strong>Host:</strong> ${escapeHtml(opts.operatorName.trim())}`
    : "";
  return renderShell(
    `Privacy Policy — ${brand}`,
    `Privacy Policy and data deletion information for ${brand} (${site}).`,
    `
    <main class="wrap"><article class="prose">
      <h1>Privacy Policy</h1>
      <p><strong>Effective date:</strong> December 2026 &middot; <strong>Service:</strong> ${brand} (<code>${site}</code>)${operator}</p>

      <h2>1. Overview</h2>
      <p>
        ${brand} is a private, invite-only family assistant. We only process information
        explicitly shared by authorised household members via the ${brand} app,
        connected messaging channels (Telegram), or allowlisted inbound
        emails.
      </p>

      <h2>2. Data We Store</h2>
      <ul>
        <li>Account and routing identifiers (such as your email address or Telegram user ID).</li>
        <li>Household information you choose to save, including calendar events, TODOs, notes, messages, and uploaded documents or media.</li>
        <li>Operational audit logs for security and troubleshooting.</li>
      </ul>

      <h2>3. Isolation &amp; Encryption</h2>
      <p>
        Each household&rsquo;s data is stored in an isolated database. Uploaded files
        and attachments are encrypted with a unique per-household encryption key
        before being stored. We do not sell household data or use it for advertising.
      </p>
      <p>
        The host console does not show your household&rsquo;s messages, lists or calendar.
        If you need troubleshooting help, a household admin can grant temporary 24-hour
        read access from the app (Household &rarr; Security) and revoke it at any time.
        Every host action affecting your household is logged in the same place.
      </p>

      <h2>4. Third-Party Services</h2>
      <p>
        To deliver messages and assistant replies, ${brand} exchanges data with the
        messaging platform you use (such as Telegram) and
        your configured AI model provider.
      </p>

      <h2>5. Data Deletion</h2>
      <p>
        Household administrators can permanently shred stored files or wipe their
        entire household workspace at any time from the <strong>Household</strong>
        area of the <a href="/app/">${brand} app</a>. You may also request data deletion
        by emailing <a href="mailto:privacy@${site}">privacy@${site}</a>.
      </p>
    </article></main>
    `,
    host,
    brand
  );
}

export function renderTermsHtml(host = "localhost", opts: PublicPageOptions = {}): string {
  const site = escapeHost(host);
  const brand = escapeHtml(opts.appName?.trim() || DEFAULT_APP_NAME);
  const operator = opts.operatorName?.trim()
    ? ` &middot; <strong>Host:</strong> ${escapeHtml(opts.operatorName.trim())}`
    : "";
  return renderShell(
    `Terms of Service — ${brand}`,
    `Terms of Service for ${brand} (${site}).`,
    `
    <main class="wrap"><article class="prose">
      <h1>Terms of Service</h1>
      <p><strong>Effective date:</strong> December 2026 &middot; <strong>Service:</strong> ${brand} (<code>${site}</code>)${operator}</p>

      <h2>1. Private Invite-Only Use</h2>
      <p>
        ${brand} is a private household organisation service. Access is restricted to
        invited household members and authorised accounts.
      </p>

      <h2>2. Household Content</h2>
      <p>
        You retain ownership of all messages, calendar entries, tasks, and documents
        you store in ${brand}. You are responsible for ensuring you have permission to
        share any information you upload.
      </p>

      <h2>3. Availability &amp; AI Assistance</h2>
      <p>
        AI-generated summaries and suggestions are provided as a convenience for
        household organisation and should be reviewed before relying on them for
        critical appointments, medical, financial, or legal matters.
      </p>

      <h2>4. Contact</h2>
      <p>
        For questions about these terms, contact
        <a href="mailto:privacy@${site}">privacy@${site}</a>.
      </p>
    </article></main>
    `,
    host,
    brand
  );
}

/** Hostnames only: anything else is dropped before it reaches the page. */
function escapeHost(host: string): string {
  return /^[a-z0-9.-]+(:[0-9]+)?$/i.test(host) ? host.toLowerCase() : "localhost";
}
