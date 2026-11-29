const React = require('react');
const { renderToString } = require('react-dom/server');
const library = require('@offscreen-webgl/react');
const { createApp } = require('./app.js');

exports.entry = require.resolve('@offscreen-webgl/react');

exports.render = function render() {
	return renderToString(React.createElement(createApp(React, library)));
};
