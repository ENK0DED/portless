// 29C Rounded +30%, Clover. The icon uses the exact same two S curves as the wordmark.
// Run bun brand/export.ts to refresh the standalone artwork after editing these paths.
export const cloverLight = { ink: "#163521", accent: "#258137" };
export const cloverDark = { ink: "#e2fee0", accent: "#96ed4d" };

const stroke = 'fill="none" stroke-width="8.58" stroke-linecap="round" stroke-linejoin="round"';

function crossover(accent: string) {
  return `<path d="M21.4448624 17.3681757C15.9962221 12.6275517 3.9 14.6191314 3.9 22.2C3.9 26.2831505 8.6918121 27.7525853 13.5608122 29.3108793"/>
    <path d="M47.0854898 29.6412251C51.7602742 31.1659975 56.2 32.9488387 56.2 37.4C56.2 44.8415258 45.4285889 47.7011828 38.1555341 43.168259"/>
    <path stroke="${accent}" d="M3.3 41.3C9.0750464 47.0750464 19.2061626 46.3159878 22.5750718 41.2127881L37.4241269 18.719544C40.8055501 13.597388 51.6081184 13.3621776 55.3 18.9"/>`;
}

export function wordmark({ ink, accent } = { ink: "var(--fg)", accent: "var(--accent)" }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5.99 -6.99 273.817 73.98" role="img" aria-label="portless" stroke="${ink}" ${stroke}>
  <path d="M3.3 57V30"/>
  <path d="M3.3 30A15.2 15.2 0 1 0 33.7 30A15.2 15.2 0 1 0 3.3 30"/>
  <path transform="translate(43.55 0)" d="M3.3 30A15.2 15.2 0 1 0 33.7 30A15.2 15.2 0 1 0 3.3 30Z"/>
  <path transform="translate(87.982 0)" d="M3.3 44.7V29Q3.3 15.3 16.1 15.3"/>
  <path transform="translate(113.426 0)" d="M6.8 6V32Q6.8 44.7 18.7 44.7M3.3 16.4H18.7"/>
  <path transform="translate(142.958 0)" d="M3.3 3.3V37Q3.3 44.7 8.4 44.7"/>
  <path transform="translate(160.99 0)" d="M27.6742746 41.4810637C17.664859 49.5670881 3.3 43.307 3.3 30C3.3 10.2 31.7 9 31.7 29.3H4.4"/>
  <g transform="translate(202.337 0)">
    ${crossover(accent)}
  </g>
</svg>`;
}

export const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="portless" stroke="${cloverLight.ink}" ${stroke}>
  <style>@media (prefers-color-scheme: dark) { svg { stroke: ${cloverDark.ink} } path[stroke] { stroke: ${cloverDark.accent} } }</style>
  <g transform="translate(2.5 3.21) scale(0.96) translate(0.99 0)">
    ${crossover(cloverLight.accent)}
  </g>
</svg>`;
