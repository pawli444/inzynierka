import { Fragment } from 'react';
import { withoutAdvisorReplyDisclaimer } from '@nutriplan/contracts';

const heading = /^#{1,6}\s+(.+)$/;
const listItem = /^([-*+]|\d{1,3}[.)])\s+(.+)$/;

function inline(text: string) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|`[^`\n]+`)/g);
  return parts.map((part, index) => {
    if (index % 2 === 0) return <Fragment key={index}>{part}</Fragment>;
    if (part.startsWith('**') || part.startsWith('__'))
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    return <em key={index}>{part.slice(1, -1)}</em>;
  });
}

export function AdvisorReply({ content }: { content: string }) {
  const lines = withoutAdvisorReplyDisclaimer(content.replace(/\r\n?/g, '\n'))
    .split('\n')
    .map((line) => line.trim());
  const blocks = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    const key = index++;
    if (!line) continue;

    const title = heading.exec(line);
    if (title) {
      blocks.push(<h3 key={key}>{inline(title[1])}</h3>);
      continue;
    }

    const firstItem = listItem.exec(line);
    if (firstItem) {
      const start = Number.parseInt(firstItem[1], 10);
      const ordered = Number.isFinite(start);
      const items = [firstItem[2]];
      let item = listItem.exec(lines[index] ?? '');
      while (item && /^\d/.test(item[1]) === ordered) {
        items.push(item[2]);
        item = listItem.exec(lines[++index] ?? '');
      }
      const entries = items.map((value, itemIndex) => <li key={itemIndex}>{inline(value)}</li>);
      blocks.push(
        ordered ? (
          <ol key={key} start={start}>
            {entries}
          </ol>
        ) : (
          <ul key={key}>{entries}</ul>
        ),
      );
      continue;
    }

    const paragraph = [line];
    while (lines[index] && !heading.test(lines[index]) && !listItem.test(lines[index])) {
      paragraph.push(lines[index++]);
    }
    blocks.push(<p key={key}>{inline(paragraph.join('\n'))}</p>);
  }
  // All model content is React text. HTML and URLs do not create elements or links.
  return <div className="advisor-reply">{blocks}</div>;
}
