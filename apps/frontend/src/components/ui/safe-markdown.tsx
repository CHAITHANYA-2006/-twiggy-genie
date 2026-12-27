import * as React from 'react';

/**
 * Pure React Markdown renderer with ZERO `dangerouslySetInnerHTML`.
 * Safely renders LLM-generated text: bold, inline code, bullet lists,
 * numbered lists, and paragraphs — immune to HTML/XSS injection.
 */
function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-stone-900">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[0.82em] text-stone-800"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export function SafeMarkdown({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let key = 0;

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    if (listType === 'ul') {
      blocks.push(
        <ul key={key++} className="my-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed">
          {listItems}
        </ul>,
      );
    } else {
      blocks.push(
        <ol key={key++} className="my-1.5 list-decimal space-y-1 pl-5 text-sm leading-relaxed">
          {listItems}
        </ol>,
      );
    }
    listItems = [];
    listType = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flushList();
      continue;
    }

    const bulletMatch = /^\s*[-*•]\s+(.*)$/.exec(line);
    if (bulletMatch) {
      if (listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(<li key={key++}>{renderInline(bulletMatch[1]!)}</li>);
      continue;
    }

    const numMatch = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (numMatch) {
      if (listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(<li key={key++}>{renderInline(numMatch[1]!)}</li>);
      continue;
    }

    flushList();
    blocks.push(
      <p key={key++} className="text-sm leading-relaxed text-stone-800 [&:not(:first-child)]:mt-2">
        {renderInline(line)}
      </p>,
    );
  }
  flushList();

  return <div className="space-y-0.5 break-words">{blocks}</div>;
}
