/** The Kinbrain logo (half a brain whose edge is the K) as an inline SVG favicon. */
const LOGO_SVG =
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>" +
  "<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='%234AA8E0'/><stop offset='1' stop-color='%231D6FA8'/></linearGradient></defs>" +
  "<rect x='8' y='8' width='84' height='84' rx='24' fill='url(%23g)'/>" +
  "<g transform='translate(2.5 -1)' stroke='%23FFFFFF' stroke-linecap='round' stroke-linejoin='round' fill='none'><path d='M47 22 C37 18 25 23 24 33 C15 37 14 51 21 56 C17 66 25 77 36 75 C39 81 47 81 47 81' stroke-width='6'/><path d='M30 40 C35 38 39 42 37 47 M27 59 C32 56 37 60 36 65 M40 28 C42 32 41 34 38 35' stroke-width='3.6' stroke-opacity='.6'/><path d='M47 22 V81 M49 52 L74 27 M49 52 L75 78' stroke-width='7.5'/><circle cx='74' cy='27' r='6' fill='%23FFFFFF' stroke='none'/><circle cx='75' cy='78' r='6' fill='%23FFFFFF' stroke='none'/></g></svg>";

export const FAVICON_LINK = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${LOGO_SVG}">`;
