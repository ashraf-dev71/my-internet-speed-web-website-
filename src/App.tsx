import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { Activity, Zap, Shield, Globe, Terminal } from 'lucide-react';
import { ActiveTab, UserNetworkInfo, SpeedTestResult } from './types';
import { fetchUserNetworkInfo } from './utils/networkUtils';
import { sanitizeHistory } from './utils/history';
import { SpeedTestView } from './components/SpeedTestView';
import { HistorySuggestionsView } from './components/HistorySuggestionsView';
// Leaflet is heavy: load the host checker only when its tab opens.
const HostCheckerLeafletView = lazy(() =>
  import('./components/HostCheckerLeafletView').then((m) => ({ default: m.HostCheckerLeafletView }))
);
import { CreatorTerminalView } from './components/CreatorTerminalView';
import { StickyBottomNav } from './components/StickyBottomNav';
import { TopCornerMenu } from './components/TopCornerMenu';
import { PrivacyPageView } from './components/PrivacyPageView';
import { GitHubGuidePageView } from './components/GitHubGuidePageView';
import { DataBurnerView } from './components/DataBurnerView';
import { APP_VERSION_LABEL } from './version';

const STORAGE_KEY = 'speedtest_network_history_v1';

// One crashing card must not white-screen the whole app.
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean }
> {
  declare props: { children: React.ReactNode };
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) {
      return (
        <div className="max-w-md mx-auto mt-16 p-6 rounded-2xl bg-white/[0.03] border border-rose-500/30 text-center">
          <p className="text-sm text-slate-200 font-semibold">Something went wrong on this page.</p>
          <p className="text-xs text-slate-400 mt-1">Your saved history is untouched. Reload to continue.</p>
          <button
            onClick={() => window.location.reload()}
            className="grad-btn mt-4 px-5 py-2 rounded-full text-xs font-bold"
          >
            Reload NetPulse
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const tabFromHash = (): ActiveTab =>
  window.location.hash.replace(/^#\/?/, '') === 'data-burner' ? 'data-burner' : 'speedtest';

export default function App() {
  const [activeTab, setActiveTabState] = useState<ActiveTab>(() =>
    typeof window !== 'undefined' ? tabFromHash() : 'speedtest'
  );
  const [burnerVisited, setBurnerVisited] = useState(activeTab === 'data-burner');

  // Data Burner is a deep-linkable page (#/data-burner); other tabs
  // keep the plain URL. Browser back/forward stays in sync.
  const setActiveTab = (tab: ActiveTab) => {
    setActiveTabState(tab);
    if (tab === 'data-burner') {
      setBurnerVisited(true);
      if (window.location.hash !== '#/data-burner') window.location.hash = '/data-burner';
    } else if (window.location.hash.replace(/^#\/?/, '') === 'data-burner') {
      window.history.pushState(null, '', window.location.pathname + window.location.search);
    }
  };

  useEffect(() => {
    const onHash = () => {
      const tab = tabFromHash();
      setActiveTabState(tab);
      if (tab === 'data-burner') setBurnerVisited(true);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const [userNetwork, setUserNetwork] = useState<UserNetworkInfo | null>(null);
  const [history, setHistory] = useState<SpeedTestResult[]>([]);
  const [latestResult, setLatestResult] = useState<SpeedTestResult | null>(null);

  // Load history from localStorage
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const clean = sanitizeHistory(JSON.parse(saved));
        setHistory(clean);
        if (clean.length > 0) setLatestResult(clean[0]);
      }
    } catch {
      // Ignore localStorage errors
    }
  }, []);

  // Fetch user network info on initial mount
  const networkSeqRef = useRef(0);
  const loadNetworkInfo = async () => {
    const seq = ++networkSeqRef.current;
    try {
      const info = await fetchUserNetworkInfo();
      // A slow earlier refresh must not overwrite a newer one.
      if (seq === networkSeqRef.current) setUserNetwork(info);
    } catch (e) {
      console.error('Failed to detect network info:', e);
    }
  };

  useEffect(() => {
    loadNetworkInfo();
  }, []);

  // Handle new speed test completed
  const handleTestComplete = (result: SpeedTestResult) => {
    setLatestResult(result);
    setHistory((prev) => {
      const updated = [result, ...prev].slice(0, 50); // keep last 50
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // localStorage quota
      }
      return updated;
    });
  };

  // Clear history
  const handleClearHistory = () => {
    setHistory([]);
    setLatestResult(null); // was left behind: old grade/share survived a clear
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  return (
    <div className="min-h-screen text-slate-100 flex flex-col font-sans selection:bg-violet-500/40 selection:text-white relative overflow-x-clip" style={{background:'linear-gradient(160deg,#070b1a,#0b1030 55%,#160b2e)'}}>
      
      {/* Ambient Soft Glow Background */}
      <div className="aurora-bg fixed inset-0 pointer-events-none z-0" aria-hidden="true" />

      {/* Top Application Header */}
      <header className="sticky top-0 z-40 w-full bg-[#0a0f26]/70 backdrop-blur-xl border-b border-white/[0.1]">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          
          {/* Logo and Brand */}
          <div 
            onClick={() => setActiveTab('speedtest')}
            className="flex items-center gap-2.5 cursor-pointer group"
          >
            <div className="grad-tile w-[38px] h-[38px] rounded-[11px] flex items-center justify-center text-white shadow-lg shadow-violet-500/40 group-hover:scale-105 transition-transform">
              <Zap className="w-5 h-5 fill-current" />
            </div>
            <div>
              <h1 className="text-base font-extrabold tracking-tight text-white leading-tight">
                Net<span className="grad-text">Pulse</span>
                <span className="ml-2 text-[10px] font-mono font-semibold text-cyan-300 align-middle">LIVE · {APP_VERSION_LABEL}</span>
              </h1>
              <p className="text-[11px] text-slate-400 leading-tight">
                {userNetwork ? `${userNetwork.city && userNetwork.city !== 'Unknown' ? userNetwork.city : userNetwork.country || 'Online'} · Cloudflare edge` : 'Detecting network…'}
              </p>
            </div>
          </div>

          {/* Right Header: Online Status & Top Corner Hamburger Menu */}
          <div className="flex items-center gap-2.5">
            <div className="hidden sm:flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.06] text-xs text-slate-300 font-mono">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>{userNetwork ? (userNetwork.city && userNetwork.city !== 'Unknown' ? userNetwork.city : userNetwork.country || 'Online') : 'Detecting…'}</span>
            </div>

            <TopCornerMenu 
              onNavigateToTab={(tab) => setActiveTab(tab)} 
              activeTab={activeTab}
            />
          </div>

        </div>
      </header>

      {/* Main Content Area (with pb-28 bottom padding so content is never hidden behind sticky nav) */}
      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto py-3 sm:py-5 pb-28 sm:pb-32">
        <ErrorBoundary>
        {/* Speed test stays mounted (hidden) across tab switches so the
            last result, stage, metrics and Quick/Full mode are retained
            instead of resetting when the user returns. */}
        <div className={activeTab === 'speedtest' ? 'animate-fadeIn' : 'hidden'} aria-hidden={activeTab !== 'speedtest'}>
          <SpeedTestView
            userNetwork={userNetwork}
            onRefreshNetwork={loadNetworkInfo}
            onTestComplete={handleTestComplete}
            latestResult={latestResult}
            previousResult={history.length > 1 ? history[1] : null}
            onNavigateToTab={(tab) => setActiveTab(tab)}
            isActive={activeTab === 'speedtest'}
          />
        </div>

        {burnerVisited && (
          <div className={activeTab === 'data-burner' ? 'animate-fadeIn' : 'hidden'} aria-hidden={activeTab !== 'data-burner'}>
            <DataBurnerView onBack={() => setActiveTab('speedtest')} isActive={activeTab === 'data-burner'} />
          </div>
        )}

        {activeTab === 'history' && (
          <div className="animate-fadeIn">
            <HistorySuggestionsView
              history={history}
              onClearHistory={handleClearHistory}
              latestResult={latestResult}
              onNavigateToTest={() => setActiveTab('speedtest')}
            />
          </div>
        )}

        {activeTab === 'hostchecker' && (
          <div className="animate-fadeIn">
            <Suspense fallback={<div className="text-center text-slate-400 text-sm py-16">Loading host checker…</div>}>
              <HostCheckerLeafletView userNetwork={userNetwork} />
            </Suspense>
          </div>
        )}

        {activeTab === 'creator' && (
          <div className="animate-fadeIn">
            <CreatorTerminalView />
          </div>
        )}

        {activeTab === 'privacy' && (
          <div className="animate-fadeIn">
            <PrivacyPageView onNavigateToTab={(tab) => setActiveTab(tab)} />
          </div>
        )}

        {activeTab === 'github-guide' && (
          <div className="animate-fadeIn">
            <GitHubGuidePageView onNavigateToTab={(tab) => setActiveTab(tab)} />
          </div>
        )}
        </ErrorBoundary>
      </main>

      {/* Footer info (above sticky bottom nav) */}
      <footer className="w-full text-center py-4 mb-16 text-[11px] text-slate-500 font-mono">
        <div className="max-w-md mx-auto px-4 flex items-center justify-center gap-3">
          <span>Client-Side SPA</span>
          <span>•</span>
          <span>Crafted by Ashraf hossen jubaed</span>
          <span>•</span>
          <a
            href="https://github.com/ashraf-dev71"
            target="_blank"
            rel="noreferrer"
            className="text-fuchsia-300 hover:underline"
          >
            GitHub
          </a>
        </div>
      </footer>

      {/* Sticky Bottom Navigation Bar */}
      <StickyBottomNav
        activeTab={activeTab}
        onTabChange={(tab) => setActiveTab(tab)}
      />

    </div>
  );
}
