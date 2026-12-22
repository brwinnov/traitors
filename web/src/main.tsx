import '@fontsource-variable/grenze-gotisch/wght.css';
import '@fontsource/alegreya-sans/400.css';
import '@fontsource/alegreya-sans/500.css';
import '@fontsource/alegreya-sans/700.css';
import './style.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { saveSeat, withAs } from './storage';
import { HostPage } from './views/host';
import { JoinPage } from './views/join';
import { Landing } from './views/landing';
import { StatsPage } from './views/stats';
import { TvEntry, TvPage } from './views/tv';

export function go(path: string) {
  history.pushState(null, '', withAs(path));
  dispatchEvent(new PopStateEvent('popstate'));
}

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => {
      setPath(location.pathname);
      scrollTo(0, 0);
    };
    addEventListener('popstate', update);
    return () => removeEventListener('popstate', update);
  }, []);

  const match = /^\/(j|h|tv)\/([A-Za-z0-9]{6})\/?$/.exec(path);
  if (path === '/stats') return <StatsPage />;
  if (/^\/tv\/?$/.test(path)) return <TvEntry />;
  if (!match) return <Landing />;
  const code = match[2]!.toUpperCase();
  if (match[1] === 'tv') return <TvPage key={code} code={code} />;
  if (match[1] === 'j') return <JoinPage key={code} code={code} />;

  // A host link carries the token after #, which browsers never send to a server.
  const token = /^#([0-9a-f]{32})$/.exec(location.hash)?.[1];
  if (token) {
    saveSeat(code, 'host', token);
    history.replaceState(null, '', withAs(`/h/${code}`));
  }
  return <HostPage key={code} code={code} />;
}

// Counts this visit in the anonymous totals on /stats. Nothing is stored in the browser.
if (!(navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl) {
  void fetch(`/api/visit?touch=${navigator.maxTouchPoints > 1 ? 1 : 0}`, { method: 'POST', keepalive: true }).catch(() => {});
}

render(<App />, document.getElementById('app')!);
