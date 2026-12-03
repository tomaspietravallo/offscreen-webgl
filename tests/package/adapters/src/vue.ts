import { createSSRApp } from 'vue';
import App from './vue.vue';

export const app = () => createSSRApp(App);
