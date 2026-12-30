// The text a user's file is written back as: a file that arrived with the UTF-8 mark keeps it (decodeText takes the mark off the text).
export function withMarkOf(bytes, text) {
  const hasMark = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return hasMark ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]) : text;
}
