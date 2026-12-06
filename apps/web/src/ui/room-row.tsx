import type { RoomSummary } from '@jam/protocol';
import { Badge } from './badge.tsx';
import { Button } from './button.tsx';
import { Icon } from './icons.tsx';
import { label, languageLabel, MODE_INFO, REGION_LABEL, SKILL_LABEL } from './format.ts';

const MODE_ICON = { live: 'users', studio: 'record', interval: 'clock' } as const;

/** One room in a list: name, mode, tags, occupancy, region, tempo, join. */
export function RoomRow({ room }: { room: RoomSummary }) {
  const full = room.occupancy >= room.capacity;
  const blocked = full || room.locked;
  const slots = Math.min(room.capacity, 16);
  return (
    <article class="room" aria-labelledby={'room-' + room.id}>
      <div class="room-main">
        <h3 class="room-name" id={'room-' + room.id}>
          <span class="truncate">{room.name}</span>
          {room.hasPassword && <Icon name="lock" size={16} label="Password required" />}
        </h3>
        {room.description && <p class="room-desc">{room.description}</p>}
        <div class="room-tags">
          <Badge tone={room.mode === 'interval' ? 'warn' : 'accent'} icon={MODE_ICON[room.mode]}>{MODE_INFO[room.mode].label}</Badge>
          {room.genre && <Badge outline>{label(room.genre)}</Badge>}
          {room.skill && <Badge outline>{SKILL_LABEL[room.skill]}</Badge>}
          {room.language && <Badge outline>{languageLabel(room.language)}</Badge>}
          {room.locked && <Badge tone="danger" icon="lock">Locked by host</Badge>}
        </div>
      </div>
      <dl class="room-meta">
        <div>
          <dt class="k">Players</dt>
          <dd class="v" aria-label={`${room.occupancy} of ${room.capacity} places taken`}>{room.occupancy}/{room.capacity}</dd>
          <dd class={'occ' + (full ? ' full' : '')} aria-hidden="true">
            {Array.from({ length: slots }, (_, i) => <i key={i} class={i < room.occupancy ? 'on' : undefined} />)}
          </dd>
        </div>
        <div>
          <dt class="k">Tempo</dt>
          <dd class="v">{room.bpm} <span class="subtle">{room.timeSig[0]}/{room.timeSig[1]}</span></dd>
        </div>
        <div>
          <dt class="k">Region</dt>
          <dd class="v sans" title={room.region ? REGION_LABEL[room.region] : 'Any region'}>{room.region ? REGION_LABEL[room.region] : 'Any'}</dd>
        </div>
      </dl>
      <div class="room-action">
        <Button
          size="sm"
          variant={blocked ? 'secondary' : 'primary'}
          href={blocked ? undefined : '/r/' + encodeURIComponent(room.id)}
          disabled={blocked}
          aria-label={blocked ? `${room.name} is ${full ? 'full' : 'locked'}` : `Join ${room.name}`}
        >
          {full ? 'Full' : room.locked ? 'Locked' : 'Join'}
        </Button>
      </div>
    </article>
  );
}
