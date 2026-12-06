import { render } from 'preact';
import './styles/tokens.css';
import './styles/base.css';
import { App } from './app.tsx';
import { loadMe } from './session.ts';

loadMe();
render(<App />, document.getElementById('app')!);
