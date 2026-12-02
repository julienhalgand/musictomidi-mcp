#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

// stdout carries the MCP protocol only: anything logged goes to stderr.
console.log = console.error;
console.info = console.error;
console.debug = console.error;

await createServer().connect(new StdioServerTransport());
