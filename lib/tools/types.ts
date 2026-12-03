import type { McpServer } from "@modelcontextprotocol/server";

/**
 * Každý modul nástrojů (mail, attachments, files, později calendar/teams…)
 * exportuje funkci tohoto typu a registruje v ní své nástroje.
 */
export type ToolModule = (server: McpServer) => void;
