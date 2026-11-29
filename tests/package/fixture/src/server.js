import * as React from 'react';
import { renderToString } from 'react-dom/server';
import * as library from '@offscreen-webgl/react';
import { createApp } from './app.js';

export const entry = import.meta.resolve('@offscreen-webgl/react');

export function render() {
	return renderToString(React.createElement(createApp(React, library)));
}
