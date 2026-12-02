// HTML sanitising for article bodies (editor output, Google Docs and Word imports, AI output).
import sanitizeHtml from 'sanitize-html';

const options = {
  allowedTags: ['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'a', 'ul', 'ol', 'li',
    'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'figure', 'figcaption', 'img', 'table', 'thead',
    'tbody', 'tr', 'th', 'td', 'hr', 'span', 'div', 'iframe', 'pre', 'code'],
  allowedAttributes: {
    a: ['href', 'target', 'rel', 'title'],
    img: ['src', 'alt', 'width', 'height', 'loading'],
    iframe: ['src', 'width', 'height', 'allow', 'allowfullscreen', 'frameborder', 'title'],
    td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'],
    '*': ['style'],
  },
  allowedStyles: {
    '*': {
      'text-align': [/^(left|right|center|justify)$/],
      'font-weight': [/^(bold|[1-9]00)$/],
      'font-style': [/^italic$/],
      'text-decoration': [/^underline$/],
    },
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  allowedIframeHostnames: ['www.youtube.com', 'www.youtube-nocookie.com', 'player.vimeo.com', 'www.facebook.com', 'platform.twitter.com'],
  transformTags: {
    a: (tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, rel: attribs.target === '_blank' ? 'noopener' : attribs.rel } }),
    h1: 'h2',
  },
  exclusiveFilter: (frame) => frame.tag === 'span' && !frame.text.trim() && !frame.mediaChildren.length,
};

export function cleanHtml(html) {
  return sanitizeHtml(String(html || ''), options).replace(/(<p>\s*(&nbsp;|\s)*<\/p>\s*){2,}/g, '<p></p>').trim();
}

export function cleanText(s, max = 500) {
  return sanitizeHtml(String(s || ''), { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, ' ').trim().slice(0, max);
}

export function youtubeEmbed(url) {
  const m = String(url || '').match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
  return m ? `https://www.youtube-nocookie.com/embed/${m[1]}` : '';
}
