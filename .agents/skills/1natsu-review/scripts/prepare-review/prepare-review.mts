#!/usr/bin/env node
import { main } from "./cli.mts";

process.exitCode = main(process.argv.slice(2));
