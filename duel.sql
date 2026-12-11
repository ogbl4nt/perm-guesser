-- Дуэль · Угадай Пермь — схема комнат и серверная логика.
-- Идемпотентный файл: безопасен и для новой базы, и как миграция поверх
-- уже применённой схемы. `create ... if not exists` не трогает существующие
-- таблицы (включая duel_private.points с уже загруженными точками),
-- а `create or replace function` заменяет только тело функции. Точки
-- загружаются отдельно файлом duel-points.sql (один раз).

create schema if not exists duel_private;
revoke all on schema duel_private from public, anon, authenticated;

create table if not exists duel_private.points (p jsonb primary key);

create table if not exists duel_private.rooms (
  id uuid primary key default gen_random_uuid(),
  users uuid[] not null,
  names text[] not null,
  hp integer[] not null default array[6000,6000],
  phase text not null default 'waiting',
  n integer not null default 0,
  target jsonb,
  used jsonb[] not null default '{}',
  flags integer[] not null default '{}',
  guesses jsonb not null default '{}',
  ends timestamptz,
  scores integer[],
  touched timestamptz not null default now()
);

-- Единственная точка входа клиента. Дедлайн 30 секунд после первого
-- подтверждения отсчитывается по серверным часам (clock_timestamp()).
-- Просроченные и неподтверждённые ответы не засчитываются.
alter table duel_private.rooms add column if not exists turn_base integer not null default 0;

create or replace function public.duel_action(action text, room uuid default null, nickname text default '', turn integer default 0, mark jsonb default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, duel_private as $$
declare r rooms; uid uuid := auth.uid(); seat int; i int; g jsonb; d float8; diff int;
begin
  if uid is null then raise exception 'Требуется вход'; end if;

  if action = 'create' then
    insert into rooms (users, names) values (array[uid], array[left(trim(nickname), 24)]) returning * into r;
  else
    select * into r from rooms where id = room for update;
    if not found then raise exception 'Комната не найдена'; end if;
  end if;

  seat := array_position(r.users, uid);
  if action = 'join' and seat is null and r.phase = 'waiting' then
    r.users := array_append(r.users, uid);
    r.names := array_append(r.names, left(trim(nickname), 24));
    seat := 2;
    r.phase := 'between';
  end if;
  if seat is null then raise exception 'Комната недоступна'; end if;

  -- Действия, меняющие состояние раунда, принимаются только от клиента,
  -- у которого turn совпадает с текущим номером раунда: это защита от
  -- устаревших запросов (повторное нажатие из старого раунда игнорируется).
  if turn = r.turn_base + r.n then
    if action = 'ready' and r.phase in ('between', 'loading', 'result') and not seat = any(r.flags) then
      r.flags := array_append(r.flags, seat);
      if cardinality(r.flags) = 2 then
        r.flags := '{}';
        if r.phase = 'loading' then
          r.phase := 'play';
        else
          select p into r.target from points where not p = any(r.used) order by random() limit 1;
          if r.target is null then raise exception 'Нет доступных точек'; end if;
          r.used := array_append(r.used, r.target);
          r.n := r.n + 1;
          r.phase := 'loading';
          r.guesses := '{}';
          r.ends := null;
          r.scores := array[0,0];
        end if;
      end if;
    elsif action = 'skip' and r.phase = 'loading' then
      r.phase := 'between';
      r.flags := '{}';
    elsif action = 'guess' and r.phase = 'play' and not r.guesses ? seat::text and (r.ends is null or clock_timestamp() < r.ends) then
      if jsonb_typeof(mark) is distinct from 'array' or jsonb_array_length(mark) <> 2 then
        raise exception 'Некорректная метка';
      end if;
      if jsonb_typeof(mark->0) <> 'number' or jsonb_typeof(mark->1) <> 'number'
         or abs((mark->>0)::numeric) > 90 or abs((mark->>1)::numeric) > 180 then
        raise exception 'Некорректная метка';
      end if;
      r.guesses := r.guesses || jsonb_build_object(seat::text, mark);
      -- Дедлайн 30 секунд после первого подтверждения (серверные часы).
      r.ends := coalesce(r.ends, clock_timestamp() + interval '30 seconds');
    elsif action = 'rematch' and r.phase = 'finished' and not seat = any(r.flags) then
      -- Реванш в той же комнате: ждём согласия обоих игроков, затем
      -- корректный сброс состояния. Ссылка комнаты не меняется.
      r.flags := array_append(r.flags, seat);
      if cardinality(r.flags) = 2 then
        r.flags := '{}';
        r.hp := array[6000,6000];
        r.phase := 'between';
        r.turn_base := r.turn_base + r.n + 1;
        r.n := 0;
        r.used := '{}';
        r.target := null;
        r.guesses := '{}';
        r.ends := null;
        r.scores := array[0,0];
      end if;
    end if;
  end if;

  if action = 'leave' and turn = r.turn_base + r.n and r.phase <> 'finished' then
    r.hp[seat] := 0;
    r.phase := 'finished';
    r.flags := '{}';
  end if;

  -- Завершение раунда выполняется независимо от turn: сервер сам закрывает
  -- раунд, когда оба подтвердили ответ или дедлайн истёк.
  if r.phase = 'play' and ((r.guesses ? '1' and r.guesses ? '2') or clock_timestamp() >= r.ends) then
    r.scores := array[0,0];
    for i in 1..2 loop
      g := r.guesses -> (i::text);
      if g is not null then
        d := 12742017.6 * asin(sqrt(least(1,
          power(sin(radians((g->>0)::float8 - (r.target->>0)::float8) / 2), 2)
          + cos(radians((g->>0)::float8)) * cos(radians((r.target->>0)::float8))
            * power(sin(radians((g->>1)::float8 - (r.target->>1)::float8) / 2), 2))));
        r.scores[i] := case when d < 30 then 5000 when d > 30000 then 0 else round(5000 * exp(-d / 2500))::int end;
      end if;
    end loop;
    diff := r.scores[1] - r.scores[2];
    r.hp[1] := greatest(0, r.hp[1] + least(0, diff));
    r.hp[2] := greatest(0, r.hp[2] - greatest(0, diff));
    r.phase := case when 0 = any(r.hp) then 'finished' else 'result' end;
    r.flags := '{}';
  end if;

  if action <> 'poll' or (select phase from rooms where id = r.id) <> r.phase then
    update rooms set
      users = r.users, names = r.names, hp = r.hp, phase = r.phase, n = r.n, turn_base = r.turn_base,
      target = r.target, used = r.used, flags = r.flags, guesses = r.guesses,
      ends = r.ends, scores = r.scores, touched = now()
    where id = r.id;
  end if;

  return jsonb_build_object(
    'id', r.id,
    'seat', seat,
    'names', r.names,
    'hp', r.hp,
    'phase', r.phase,
    'n', r.n,
    'turn_token', r.turn_base + r.n,
    'target', r.target,
    'ready', seat = any(r.flags),
    'sent', r.guesses ? seat::text,
    'ends', r.ends,
    'now', clock_timestamp(),
    'scores', r.scores,
    'guesses', case when r.phase in ('result', 'finished') then r.guesses end,
    'want', case when r.phase = 'finished' then cardinality(r.flags) else 0 end
  );
end $$;

revoke all on function public.duel_action(text, uuid, text, integer, jsonb) from public, anon;
grant execute on function public.duel_action(text, uuid, text, integer, jsonb) to authenticated;
