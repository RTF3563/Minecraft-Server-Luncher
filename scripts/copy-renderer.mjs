import { cpSync, mkdirSync } from "fs";
mkdirSync("dist/renderer", { recursive: true });
cpSync("src/renderer", "dist/renderer", { recursive: true });
cpSync("build/icon.png", "dist/renderer/icon.png");
