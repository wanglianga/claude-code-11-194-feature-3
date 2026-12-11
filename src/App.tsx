import { useState } from 'react';
import { ProofDesk } from './components/ProofDesk';
import { ReplayDesk } from './components/ReplayDesk';

type View = 'proof' | 'replay';

function isReplayLocation(): boolean {
  const hash = window.location.hash.replace(/^#/, '');
  return hash.startsWith('replay') || /\/rehearsal\/?$/.test(window.location.pathname);
}

function initialView(): View {
  return isReplayLocation() ? 'replay' : 'proof';
}

/**
 * 顶层视图切换：校样台（补织格签认，保持原有功能）与走针回放（新增）。
 * 两者共用同一份发布版；走针回放也可直接用 /rehearsal/ 路径打开。
 */
export default function App() {
  const [view, setView] = useState<View>(initialView);

  function change(next: View) {
    setView(next);
    window.location.hash = next === 'replay' ? '#replay' : '';
  }

  return (
    <div className="app-shell">
      <nav className="view-switch" aria-label="工作台切换">
        <button
          type="button"
          id="view-proof"
          className={`view-tab${view === 'proof' ? ' view-tab-active' : ''}`}
          aria-pressed={view === 'proof'}
          onClick={() => change('proof')}
        >
          校样台
        </button>
        <button
          type="button"
          id="view-replay"
          className={`view-tab${view === 'replay' ? ' view-tab-active' : ''}`}
          aria-pressed={view === 'replay'}
          onClick={() => change('replay')}
        >
          走针回放
        </button>
      </nav>
      {view === 'proof' ? <ProofDesk /> : <ReplayDesk />}
    </div>
  );
}
