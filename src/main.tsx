import { createRoot } from 'react-dom/client';
import App from './App';
import { proofMetrics } from './weave/metrics';
import { runReplayEngineTests } from './rehearsal/selftest';
import './styles.css';

// 指标单例在模块导入时即挂到 window.__WEAVE_PROOF__，验收脚本可尽早读取。
void proofMetrics;
// 走针回放引擎自测入口（仅暴露函数，不在启动时执行）。
void runReplayEngineTests;

const container = document.getElementById('root');
if (!container) throw new Error('缺少 #root 挂载节点');

createRoot(container).render(<App />);
