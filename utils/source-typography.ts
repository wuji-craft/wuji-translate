interface TypographySource {
  node: Text | Element;
  parent: Element | null;
  value: string;
}

// 字号取样
export function readSourceTypography(sources: readonly TypographySource[]) {
  const styles = new Map<Element, CSSStyleDeclaration | undefined>();
  const groups = new Map<string, { fontSize: string; lineHeight: string; characters: number }>();
  for (const { node, parent, value } of sources) {
    if (!(node instanceof Text) || !parent) continue;
    const characters = Array.from(value.replace(/\s/gu, '')).length;
    if (!characters) continue;

    if (!styles.has(parent)) styles.set(parent, parent.ownerDocument.defaultView?.getComputedStyle(parent));
    const style = styles.get(parent);
    if (!style?.fontSize || !style.lineHeight) continue;
    const { fontSize, lineHeight } = style;
    const key = fontSize + '/' + lineHeight;
    const group = groups.get(key);
    if (group) group.characters += characters;
    else groups.set(key, { fontSize, lineHeight, characters });
  }

  let dominant: { fontSize: string; lineHeight: string; characters: number } | undefined;
  for (const group of groups.values()) {
    if (!dominant || group.characters > dominant.characters) dominant = group;
  }
  return dominant;
}
