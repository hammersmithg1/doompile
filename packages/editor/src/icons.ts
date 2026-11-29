import icons from '../../design/icons.json';

/** Shared, trusted icon geometry; document content never supplies SVG markup. */
export const editorIcon = (name: keyof typeof icons.icons, flip = false) => `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${flip ? ' style="transform:scaleX(-1)"' : ''}>${icons.icons[name].nodes.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([key, value]) => `${key}="${value}"`).join(' ')}/>`).join('')}</svg>`;
