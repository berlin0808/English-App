-- AI Prompts table for Settings → AI Prompts
-- Run once in Supabase Dashboard → SQL Editor.
-- Each user has at most one row per prompt type; RLS keeps rows private.

create table if not exists public.ai_prompts (
  user_id       uuid not null references auth.users(id) on delete cascade,
  prompt_key    text not null check (prompt_key in ('speaking_correction', 'sentence_practice')),
  system_prompt text not null,
  user_prompt   text not null,
  updated_at    timestamptz not null default now(),
  primary key (user_id, prompt_key)
);

alter table public.ai_prompts enable row level security;

drop policy if exists "own prompts" on public.ai_prompts;
create policy "own prompts" on public.ai_prompts
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
