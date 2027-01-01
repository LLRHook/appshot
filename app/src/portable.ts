import { mount } from 'svelte';
import './routes/layout.css';
import Editor from './routes/+page.svelte';

const target = document.getElementById('editor');
if (!target) throw new Error('Missing editor container');
mount(Editor, { target });
