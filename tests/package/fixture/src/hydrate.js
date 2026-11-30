import * as React from 'react';
import { hydrateRoot } from 'react-dom/client';
import * as library from '@offscreen-webgl/react';
import { createApp } from './app.js';

hydrateRoot(document.getElementById('root'), React.createElement(createApp(React, library)));
