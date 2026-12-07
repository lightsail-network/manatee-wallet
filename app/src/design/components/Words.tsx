/** The recovery words, numbered by CSS. */
export function Words({ words, label, hidden }: { words: readonly string[]; label?: string; hidden?: boolean }) {
  return (
    <ol className="words" aria-label={label} aria-hidden={hidden || undefined}>
      {words.map((word, i) => (
        <li key={i}>{word}</li>
      ))}
    </ol>
  );
}
