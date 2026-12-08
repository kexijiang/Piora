"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SlashCommandInfo } from "@/hooks/useAgentSession";
import type { ChatCommandCatalog } from "@/lib/chat-command-types";
import { resolveSlashCommandCatalog } from "@/lib/commands";

interface LandingSlashCommandsResponse {
  success?: boolean;
  data?: {
    commands?: SlashCommandInfo[];
    catalog?: ChatCommandCatalog;
  };
  error?: string;
}

/**
 * Load read-only slash command metadata (skills, extensions, prompt templates)
 * for the pre-session launcher without eagerly creating a session file.
 */
export function useLandingSlashCommands(cwd: string | null) {
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [commandCatalog, setCommandCatalog] = useState<ChatCommandCatalog | undefined>(undefined);
  const [slashCommandsLoading, setSlashCommandsLoading] = useState(false);
  const [slashCommandsError, setSlashCommandsError] = useState<string | null>(null);

  const scopeRef = useRef<string | null>(cwd);
  scopeRef.current = cwd;
  const loadSequenceRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Reset state in cleanup (which runs before child effects for the next `cwd`)
  // so switching projects while `/` is open clears stale items without aborting
  // the new scope's fetch triggered by ChatInput.
  useEffect(() => {
    return () => {
      loadSequenceRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      setSlashCommands([]);
      setCommandCatalog(undefined);
      setSlashCommandsLoading(false);
      setSlashCommandsError(null);
    };
  }, [cwd]);

  const loadSlashCommands = useCallback(async (): Promise<SlashCommandInfo[]> => {
    const requestCwd = cwd;
    const sequence = ++loadSequenceRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setSlashCommandsLoading(true);
    setSlashCommandsError(null);

    const url = requestCwd
      ? `/api/agent/commands?cwd=${encodeURIComponent(requestCwd)}`
      : "/api/agent/commands";

    try {
      const response = await fetch(url, { cache: "no-store", signal: controller.signal });
      const payload = await response.json().catch(() => ({})) as LandingSlashCommandsResponse;
      if (!response.ok) {
        throw new Error(payload.error || `HTTP ${response.status}`);
      }
      if (sequence !== loadSequenceRef.current || scopeRef.current !== requestCwd) {
        return [];
      }
      const commands = payload.data?.commands ?? [];
      const catalog = resolveSlashCommandCatalog(commands, payload.data?.catalog);
      setCommandCatalog(catalog);
      setSlashCommands(commands);
      return commands;
    } catch (error) {
      if (controller.signal.aborted || sequence !== loadSequenceRef.current || scopeRef.current !== requestCwd) {
        return [];
      }
      setSlashCommandsError(error instanceof Error ? error.message : String(error));
      return [];
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (sequence === loadSequenceRef.current && scopeRef.current === requestCwd) {
        setSlashCommandsLoading(false);
      }
    }
  }, [cwd]);

  return {
    slashCommands,
    commandCatalog,
    slashCommandsLoading,
    slashCommandsError,
    loadSlashCommands,
  };
}
