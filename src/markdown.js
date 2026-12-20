import createDOMPurify from 'dompurify';
import { marked } from 'marked';

// Model output can be steered by page content, so nothing here may load a remote resource:
// an image URL would otherwise leak data without a click.
const CONFIG = {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
  ALLOWED_ATTR: ['href', 'align', 'start'],
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^https?:/i,
  RETURN_DOM_FRAGMENT: true,
};

export function createRenderer(win) {
  const purify = createDOMPurify(win);
  return (text) => {
    const frag = purify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: true }), CONFIG);
    for (const a of frag.querySelectorAll('a')) a.title = a.getAttribute('href') || '';
    return frag;
  };
}
