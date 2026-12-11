import './harness.css';
import { startControlPanel } from '../src/dashboard/main.ts';
import { harnessPortFactory } from './harness-service.ts';

void startControlPanel(document.getElementById('app')!, harnessPortFactory);
