const TELEGRAM_SAFE_MAX_CHARS = 3900;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Converts common lightweight Markdown from LLM replies (`**bold**`, `*italic*`,
 * `` `code` ``, `# Heading`) into safe Telegram HTML (`parse_mode: "HTML"`).
 * Always HTML-escapes raw text first so arbitrary symbols like `<`, `>`, `&`
 * never break Telegram's HTML parser.
 */
export function formatTelegramHtml(input: string): string {
  const codeBlocks: string[] = [];
  const codeSpans: string[] = [];

  // Extract fenced code blocks first so inner newlines/markdown are preserved verbatim.
  const withoutBlocks = input.replace(
    /```(?:[a-zA-Z0-9_-]+)?\n?([\s\S]*?)```/g,
    (_match, code: string) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre>${escapeHtml(code.replace(/\n$/, ""))}</pre>`);
      return `\u0000BLOCK${idx}\u0000`;
    }
  );

  // Extract inline code spans so inner markdown characters are untouched.
  const withPlaceholders = withoutBlocks.replace(
    /`([^`\n]+)`/g,
    (_match, code: string) => {
      const idx = codeSpans.length;
      codeSpans.push(`<code>${escapeHtml(code)}</code>`);
      return `\u0000CODE${idx}\u0000`;
    }
  );

  let html = escapeHtml(withPlaceholders);

  // Markdown headings at start of line -> bold
  html = html.replace(/^#{1,4}\s+(.+)$/gm, "<b>$1</b>");

  // **bold** -> <b>bold</b>
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");

  // *italic* (not leading bullet "* ") -> <i>italic</i>
  html = html.replace(
    /(^|[^\w*])\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*(?=[^\w*]|$)/g,
    "$1<i>$2</i>"
  );

  // Restore code spans and fenced code blocks
  html = html.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => {
    return codeSpans[Number(idx)] ?? "";
  });
  html = html.replace(/\u0000BLOCK(\d+)\u0000/g, (_m, idx: string) => {
    return codeBlocks[Number(idx)] ?? "";
  });

  return html;
}

/**
 * Splits long replies into chunks safely under Telegram's 4,096-character limit,
 * preferring paragraph (`\n\n`) and newline (`\n`) boundaries.
 */
export function chunkTelegramText(
  text: string,
  maxLen = TELEGRAM_SAFE_MAX_CHARS
): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf("\n\n", maxLen);
    if (splitAt < maxLen * 0.4) {
      splitAt = remaining.lastIndexOf("\n", maxLen);
    }
    if (splitAt < maxLen * 0.4) {
      splitAt = remaining.lastIndexOf(" ", maxLen);
    }
    if (splitAt <= 0) {
      splitAt = maxLen;
    }

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}
