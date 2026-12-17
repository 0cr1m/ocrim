export const toFixed = (num: number | string | null | undefined, decimals: number): string => {
  return (num !== undefined && num !== null) ? Number(num).toFixed(decimals) : '---';
};

export const reverseAngle = (ang: number): number => {
  return (ang + 180) % 360;
};

type AngleInput = number | { value?: number | string } | null | undefined;

const resolveAngleValue = (ang: AngleInput): number => {
  if (typeof ang !== 'number' && ang && ang.value !== undefined) {
    return Number(ang.value);
  }
  return Number(ang);
};

const resolveArrowHtml = (ang: AngleInput): string => {
  const angle = resolveAngleValue(ang);
  const arrows = ['&rarr;', '&nearr;', '&uarr;', '&nwarr;', '&larr;', '&swarr;', '&darr;', '&searr;'];
  let arrowId = 0;
  if (angle >= 22.5 && angle < 337.5) arrowId = Math.floor((angle + 22.5) / 45);
  return arrows[arrowId] || arrows[0] || '';
};

export const showArrow = (ang: AngleInput): string => {
  return resolveArrowHtml(ang);
};

// 显示角度和箭头
export const showAngle = (ang: AngleInput): string => {
  const angle = resolveAngleValue(ang);
  return `${resolveArrowHtml(angle)} ${angle.toFixed(0)}°`;
};

/** 区间耗时使用包含日期偏移的分钟数，也兼容只有钟面时刻的跨午夜数据。 */
export const getSegmentDurationMinutes = (leave: number, arrive: number): number | null => {
  const difference = Number(arrive) - Number(leave);
  const duration = difference < 0 ? difference + 24 * 60 : difference;
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
};

export const formatDuration = (minutes: number): string => {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainingMinutes = minutes % 60;

  let result = '';
  if (days > 0) result += `${days} 天`;
  if (hours > 0) result += `${result ? ' ' : ''}${hours} 小时`;
  if (remainingMinutes > 0) result += `${result ? ' ' : ''}${remainingMinutes} 分钟`;
  else result += '整';
  return result;
};

export const formatDurationCompact = (minutes: number): string => {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainingMinutes = minutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}天`);
  if (hours > 0) parts.push(`${hours}小时`);
  parts.push(`${remainingMinutes}分钟`);
  return parts.join('');
};

export const formatTime = (minutes: number | string): string => {
  const value = Number(minutes);
  if (!Number.isFinite(value)) return '---';
  const hours = Math.floor((value % 1440) / 60);
  const remainingMinutes = value % 60;
  return `${String(hours).padStart(2, '0')}:${String(remainingMinutes).padStart(2, '0')}`;
};

export const formatDay = (minutes: number | string): number => {
  const value = Number(minutes);
  if (!Number.isFinite(value)) return 0;
  return Math.floor(value / 1440);
};

export const formatTimeInHTML = (minutes: number): string => {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainingMinutes = minutes % 60;

  return `<span>${String(hours).padStart(2, '0')}</span>:<span>${String(remainingMinutes).padStart(2, '0')}</span>` +
    ((days > 0) ? `<span><sup>+${days}</sup></span>` : '');
};

const CHINESE_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export const formatIsoDateShort = (isoDate: string | null | undefined): string => {
  const value = isoDate?.trim() || '';
  const match = /^\d{4}-(\d{2}-\d{2})$/.exec(value);
  return match ? match[1]! : value;
};

export const formatChineseWeekday = (isoDate: string | null | undefined): string => {
  const value = isoDate?.trim() || '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return '';
  const probe = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return CHINESE_WEEKDAYS[probe.getUTCDay()] ?? '';
};
