import { stripHtml, toRegularSpaces } from './html-text';

describe('stripHtml', () => {
  it('returns an empty string for nullish input', () => {
    expect(stripHtml(null)).toBe('');
    expect(stripHtml(undefined)).toBe('');
    expect(stripHtml('')).toBe('');
  });

  it('leaves plain text untouched', () => {
    expect(stripHtml('hello world')).toBe('hello world');
  });

  it('drops inline and block tags', () => {
    expect(stripHtml('<p>Fix the <strong>flaky</strong> tests</p>')).toBe('Fix the flaky tests');
  });

  it('joins paragraphs and headings into a single line', () => {
    expect(stripHtml('<h1>Title</h1><p>Body copy</p>')).toBe('Title Body copy');
  });

  it('decodes the common HTML entities Quill emits', () => {
    expect(stripHtml('Tom&nbsp;&amp;&nbsp;Jerry &lt;3 &quot;fun&quot; &#39;quotes&#39;')).toBe(
      `Tom & Jerry <3 "fun" 'quotes'`,
    );
  });

  it('trims leading/trailing whitespace from block markup', () => {
    expect(stripHtml('  <p>  padded  </p>  ')).toBe('padded');
  });
});

describe('toRegularSpaces', () => {
  it('turns a lone space between two words into a plain space', () => {
    expect(toRegularSpaces('<p>Confirm&nbsp;the&nbsp;venue</p>')).toBe('<p>Confirm the venue</p>');
    expect(toRegularSpaces('Tom&nbsp;&amp;&nbsp;Jerry')).toBe('Tom &amp; Jerry');
  });

  it('looks past inline tags to the words either side', () => {
    expect(
      toRegularSpaces(
        '<h2>Agenda</h2><p><strong>Confirm&nbsp;the&nbsp;venue</strong>&nbsp;by&nbsp;Friday</p>',
      ),
    ).toBe('<h2>Agenda</h2><p><strong>Confirm the venue</strong> by Friday</p>');
    expect(
      toRegularSpaces(
        '<p>Read&nbsp;<a href="https://example.com">the&nbsp;docs</a>&nbsp;first</p>',
      ),
    ).toBe('<p>Read <a href="https://example.com">the docs</a> first</p>');
    expect(toRegularSpaces('<p>Where&nbsp;<span>e^x</span>&nbsp;grows</p>')).toBe(
      '<p>Where <span>e^x</span> grows</p>',
    );
  });

  it('keeps a run of spaces, which a plain run would collapse', () => {
    expect(toRegularSpaces('<p>Name:&nbsp;&nbsp;&nbsp;Board</p>')).toBe(
      '<p>Name:&nbsp;&nbsp;&nbsp;Board</p>',
    );
    // Two spaces split by a tag are still a run.
    expect(toRegularSpaces('<p>one&nbsp;<em>&nbsp;two</em></p>')).toBe(
      '<p>one&nbsp;<em>&nbsp;two</em></p>',
    );
  });

  it('keeps a space at the start or end of a line', () => {
    expect(toRegularSpaces('<p>&nbsp;indented&nbsp;line</p>')).toBe('<p>&nbsp;indented line</p>');
    expect(toRegularSpaces('<p><strong>trailing&nbsp;</strong></p>')).toBe(
      '<p><strong>trailing&nbsp;</strong></p>',
    );
    expect(toRegularSpaces('<ol><li data-list="bullet">item&nbsp;</li></ol>')).toBe(
      '<ol><li data-list="bullet">item&nbsp;</li></ol>',
    );
    expect(toRegularSpaces('before&nbsp;<br>&nbsp;after')).toBe('before&nbsp;<br>&nbsp;after');
    expect(toRegularSpaces('&nbsp;loose&nbsp;text&nbsp;')).toBe('&nbsp;loose text&nbsp;');
  });

  it('leaves tags, escaped text and code blocks alone', () => {
    expect(toRegularSpaces('<a href="https://example.com/?q=a&nbsp;b">link</a>')).toBe(
      '<a href="https://example.com/?q=a&nbsp;b">link</a>',
    );
    expect(toRegularSpaces('<p>Type&nbsp;&amp;nbsp;</p>')).toBe('<p>Type &amp;nbsp;</p>');
    expect(toRegularSpaces('<pre>\nconst  total = 1;\n</pre>')).toBe(
      '<pre>\nconst  total = 1;\n</pre>',
    );
    expect(toRegularSpaces('')).toBe('');
  });
});
