// The docs theme can differ from the system theme. Both sizes reserve the
// wordmark's aspect ratio before the external SVG loads.
export function Wordmark({ compact = false }: { compact?: boolean }) {
  const height = compact ? 21 : 28;
  const width = Math.round((height * 273.817) / 73.98);
  return (
    <>
      <img
        className="block dark:hidden"
        src="/portless.svg"
        width={width}
        height={height}
        alt="portless"
      />
      <img
        className="hidden dark:block"
        src="/portless-dark.svg"
        width={width}
        height={height}
        alt="portless"
      />
    </>
  );
}
