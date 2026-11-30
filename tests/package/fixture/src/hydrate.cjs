const React = require('react');
const { hydrateRoot } = require('react-dom/client');
const library = require('@offscreen-webgl/react');
const { createApp } = require('./app.js');

hydrateRoot(document.getElementById('root'), React.createElement(createApp(React, library)));
