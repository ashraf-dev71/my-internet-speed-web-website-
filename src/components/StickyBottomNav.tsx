import React from 'react';
import { Gauge, History, Globe, User, Flame } from 'lucide-react';
import { ActiveTab } from '../types';

interface StickyBottomNavProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
}

export const StickyBottomNav: React.FC<StickyBottomNavProps> = ({ activeTab, onTabChange }) => {
  const tabs = [
    { id: 'speedtest' as ActiveTab, label: 'Speed', icon: Gauge },
    { id: 'history' as ActiveTab, label: 'History', icon: History },
    { id: 'hostchecker' as ActiveTab, label: 'Host', icon: Globe },
    { id: 'data-burner' as ActiveTab, label: 'Burner', icon: Flame },
    { id: 'creator' as ActiveTab, label: 'Creator', icon: User },
  ];

  return (
    <nav aria-label="Main"
      id="main-sticky-bottom-nav"
      className="fixed bottom-0 left-0 w-full z-[1000] bg-[#0a0f26]/80 backdrop-blur-2xl border-t border-white/[0.12] shadow-2xl"
      style={{ position: 'fixed', bottom: 0, width: '100%', zIndex: 1000, paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="max-w-md mx-auto px-2 py-2 flex items-center justify-between">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`nav-btn-${tab.id}`}
              onClick={() => {
                onTabChange(tab.id);
                window.scrollTo({ top: 0, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
              }}
              className={`flex-1 min-w-0 flex flex-col items-center justify-center py-1.5 px-2 rounded-xl transition-all duration-200 min-h-[46px] ${
                isActive
                  ? 'text-white font-semibold bg-white/[0.08]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.03]'
              }`}
            >
              <div className="relative">
                <Icon className={`w-5 h-5 transition-transform duration-200 ${isActive ? 'scale-110' : ''}`} />
                {isActive && (
                  <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-4 h-1 grad-tile rounded-full" />
                )}
              </div>
              <span className={`text-[11px] mt-1 tracking-tight truncate ${isActive ? 'grad-text font-bold' : 'text-slate-400'}`}>
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
