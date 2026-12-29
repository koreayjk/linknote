const leadingHeading = /^((?:[ \t]*\r?\n)* {0,3}#[ \t]+)([^\r\n]+)(\r?\n(?:[ \t]*\r?\n)*|$)/;

function findTitleHeading(markdown: string, title: string) {
  const match = markdown.match(leadingHeading);
  if (!match || match[2].trim().replace(/[ \t]+#+$/, '').trim().normalize('NFC') !== title.trim().normalize('NFC')) {
    return null;
  }
  return match;
}

export function splitLeadingTitleHeading(markdown: string, title: string): { prefix: string; body: string } {
  const heading = findTitleHeading(markdown, title)?.[0] ?? '';
  return { prefix: heading, body: markdown.slice(heading.length) };
}

export function joinLeadingTitleHeading(prefix: string, body: string): string {
  return prefix && body && !prefix.endsWith('\n') ? prefix + '\n\n' + body : prefix + body;
}

export function replaceLeadingTitleHeading(markdown: string, oldTitle: string, newTitle: string): string {
  const heading = findTitleHeading(markdown, oldTitle);
  if (!heading) return markdown;
  return heading[1] + newTitle + heading[3] + markdown.slice(heading[0].length);
}
