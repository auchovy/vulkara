//! 新建任务表单编辑的重复规则，以及它与 `when`、Cron 表达式之间的双向映射。
//! 对应 Electron `packages/app/src/scheduled/recurrence.ts`。

use std::collections::BTreeSet;

/// 新建表单编辑的重复规则。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Recurrence {
    Hourly { hours: u32 },
    Daily { time: String },
    /// `days` 使用 ISO 星期编号：1 是周一，7 是周日。
    Weekly { days: Vec<u32>, time: String },
    Monthly { day: u32, time: String },
    Cron { cron: String },
}

/// 频率选择项（与 `FREQUENCY_OPTIONS` 对齐）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FrequencyKind {
    Hourly,
    Daily,
    Weekly,
    Monthly,
    Cron,
}

impl FrequencyKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Hourly => "每小时",
            Self::Daily => "每天",
            Self::Weekly => "每周",
            Self::Monthly => "每月",
            Self::Cron => "自定义",
        }
    }
}

/// 创建请求接受的 `when`。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WhenInput {
    Every { every: String, tz: String },
    Cron { cron: String, tz: String },
}

pub fn default_recurrence() -> Recurrence {
    Recurrence::Daily {
        time: "09:00".to_string(),
    }
}

impl Recurrence {
    pub fn kind(&self) -> FrequencyKind {
        match self {
            Self::Hourly { .. } => FrequencyKind::Hourly,
            Self::Daily { .. } => FrequencyKind::Daily,
            Self::Weekly { .. } => FrequencyKind::Weekly,
            Self::Monthly { .. } => FrequencyKind::Monthly,
            Self::Cron { .. } => FrequencyKind::Cron,
        }
    }

    /// 切换频率时重置为该频率的默认规则。
    pub fn for_kind(kind: FrequencyKind) -> Recurrence {
        match kind {
            FrequencyKind::Hourly => Self::Hourly { hours: 1 },
            FrequencyKind::Daily => Self::Daily {
                time: "09:00".into(),
            },
            FrequencyKind::Weekly => Self::Weekly {
                days: vec![1],
                time: "09:00".into(),
            },
            FrequencyKind::Monthly => Self::Monthly {
                day: 1,
                time: "09:00".into(),
            },
            FrequencyKind::Cron => Self::Cron {
                cron: "0 9 * * *".into(),
            },
        }
    }
}

/// 重复规则里的一天中的时刻（`HH:MM`）。
pub fn time_of(recurrence: &Recurrence) -> Option<&str> {
    match recurrence {
        Recurrence::Daily { time }
        | Recurrence::Weekly { time, .. }
        | Recurrence::Monthly { time, .. } => Some(time),
        _ => None,
    }
}

/// 读取 `HH:MM`，非法部分分别回退到 9 时与 0 分。
pub fn clock_of(time: &str) -> (u32, u32) {
    let mut parts = time.split(':');
    let hour = parts
        .next()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|hour| (0..=23).contains(hour))
        .map(|hour| hour as u32)
        .unwrap_or(9);
    let minute = parts
        .next()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|minute| (0..=59).contains(minute))
        .map(|minute| minute as u32)
        .unwrap_or(0);
    (hour, minute)
}

pub fn format_clock(hour: u32, minute: u32) -> String {
    format!("{hour:02}:{minute:02}")
}

pub fn cron_of(recurrence: &Recurrence) -> String {
    if let Recurrence::Cron { cron } = recurrence {
        return cron.clone();
    }
    let time = time_of(recurrence).unwrap_or("00:00");
    let (hour, minute) = clock_of(time);
    match recurrence {
        Recurrence::Hourly { hours } => format!("{minute} */{hours} * * *"),
        Recurrence::Daily { .. } => format!("{minute} {hour} * * *"),
        Recurrence::Weekly { days, .. } => {
            let mut sorted = days.clone();
            sorted.sort_unstable();
            let joined = sorted
                .into_iter()
                .map(|day| if day == 7 { 0 } else { day })
                .map(|day| day.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let days = if joined.is_empty() {
                "*".to_string()
            } else {
                joined
            };
            format!("{minute} {hour} * * {days}")
        }
        Recurrence::Monthly { day, .. } => format!("{minute} {hour} {day} * *"),
        Recurrence::Cron { .. } => unreachable!("已在函数开头返回"),
    }
}

/// 创建调用接受的 `when`：按小时间隔为 `every`，其余为 Cron。
pub fn when_of(recurrence: &Recurrence, tz: &str) -> WhenInput {
    match recurrence {
        Recurrence::Hourly { hours } => WhenInput::Every {
            every: format!("{hours} {}", if *hours == 1 { "hour" } else { "hours" }),
            tz: tz.to_string(),
        },
        _ => WhenInput::Cron {
            cron: cron_of(recurrence),
            tz: tz.to_string(),
        },
    }
}

/// 保留用户选的频率，只采用提示词推断出的时刻、星期或日期。
pub fn merge_recurrence(choice: Recurrence, inferred: Option<&Recurrence>) -> Recurrence {
    let Some(inferred) = inferred else {
        return choice;
    };
    let time = time_of(inferred).map(str::to_string);
    match choice {
        Recurrence::Hourly { .. } | Recurrence::Cron { .. } => choice,
        Recurrence::Daily { time: chosen } => match time {
            Some(time) => Recurrence::Daily { time },
            None => Recurrence::Daily { time: chosen },
        },
        Recurrence::Weekly { days, time: chosen } => Recurrence::Weekly {
            days: match inferred {
                Recurrence::Weekly { days, .. } => days.clone(),
                _ => days,
            },
            time: time.unwrap_or(chosen),
        },
        Recurrence::Monthly { day, time: chosen } => Recurrence::Monthly {
            day: match inferred {
                Recurrence::Monthly { day, .. } => *day,
                _ => day,
            },
            time: time.unwrap_or(chosen),
        },
    }
}

/// 把 Cron 读回预设；六字段表达式取分及之后的字段。
pub fn recurrence_of_cron(cron: &str) -> Recurrence {
    let source: Vec<&str> = cron.split_whitespace().collect();
    let fields: Vec<&str> = if source.len() == 6 {
        source[1..].to_vec()
    } else {
        source
    };
    if fields.len() != 5 {
        return Recurrence::Cron {
            cron: cron.to_string(),
        };
    }
    let [minute_field, hour_field, dom_field, month_field, dow_field] =
        [fields[0], fields[1], fields[2], fields[3], fields[4]];
    let normalized = fields.join(" ");
    let as_cron = || Recurrence::Cron {
        cron: normalized.clone(),
    };

    if month_field != "*" {
        return as_cron();
    }
    let Some(minute) = plain_number(minute_field) else {
        return as_cron();
    };

    if dom_field == "*" && dow_field == "*" {
        let Some(hour) = plain_number(hour_field) else {
            return as_cron();
        };
        return Recurrence::Daily {
            time: format_clock(hour as u32, minute as u32),
        };
    }

    if dom_field == "*" {
        let Some(days) = weekdays_of(dow_field) else {
            return as_cron();
        };
        let Some(hour) = plain_number(hour_field) else {
            return as_cron();
        };
        return Recurrence::Weekly {
            days,
            time: format_clock(hour as u32, minute as u32),
        };
    }

    if dow_field == "*" {
        let Some(hour) = plain_number(hour_field) else {
            return as_cron();
        };
        let Some(day) = plain_number(dom_field) else {
            return as_cron();
        };
        return Recurrence::Monthly {
            day: day as u32,
            time: format_clock(hour as u32, minute as u32),
        };
    }

    as_cron()
}

pub fn is_valid_cron(cron: &str) -> bool {
    parse_cron(cron).is_some()
}

fn plain_number(field: &str) -> Option<u64> {
    if field.is_empty() || !field.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    field.parse::<u64>().ok()
}

/// ISO 星期入、Cron 星期日出：1–7 且周日最后。
fn weekdays_of(field: &str) -> Option<Vec<u32>> {
    let values = parse_field(field, 0, 7)?;
    let unique: BTreeSet<u32> = values
        .into_iter()
        .map(|day| if day == 0 || day == 7 { 7 } else { day })
        .collect();
    Some(unique.into_iter().collect())
}

/// 解析后的五字段 Cron。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedCron {
    pub minutes: BTreeSet<u32>,
    pub hours: BTreeSet<u32>,
    pub days_of_month: BTreeSet<u32>,
    pub months: BTreeSet<u32>,
    pub days_of_week: BTreeSet<u32>,
    pub any_day_of_month: bool,
    pub any_day_of_week: bool,
}

pub fn parse_cron(cron: &str) -> Option<ParsedCron> {
    let fields: Vec<&str> = cron.split_whitespace().collect();
    if fields.len() != 5 {
        return None;
    }
    let [minute_field, hour_field, dom_field, month_field, dow_field] =
        [fields[0], fields[1], fields[2], fields[3], fields[4]];
    let minutes = parse_field(minute_field, 0, 59)?;
    let hours = parse_field(hour_field, 0, 23)?;
    let days_of_month = parse_field(dom_field, 1, 31)?;
    let months = parse_field(month_field, 1, 12)?;
    let mut days_of_week = parse_field(dow_field, 0, 7)?;

    // 周日既是 0 也是 7，规范化后只需检查一次成员。
    let had_seven = days_of_week.remove(&7);
    if had_seven {
        days_of_week.insert(0);
    }

    Some(ParsedCron {
        minutes,
        hours,
        days_of_month,
        months,
        days_of_week,
        any_day_of_month: dom_field == "*",
        any_day_of_week: dow_field == "*",
    })
}

fn parse_field(field: &str, min: u32, max: u32) -> Option<BTreeSet<u32>> {
    let mut values = BTreeSet::new();
    for part in field.split(',') {
        let (body, step_text) = match part.split_once('/') {
            Some((body, step)) => (body, Some(step)),
            None => (part, None),
        };
        let step = match step_text {
            None => 1,
            Some(text) => {
                if text.is_empty() || !text.chars().all(|ch| ch.is_ascii_digit()) {
                    return None;
                }
                let parsed = text.parse::<i64>().ok()?;
                if parsed < 1 {
                    return None;
                }
                parsed
            }
        };
        let (from, to) = if body == "*" {
            (min as i64, max as i64)
        } else if body.contains('-') {
            read_range(body)?
        } else {
            read_range(&format!("{body}-{body}"))?
        };
        if from < min as i64 || to > max as i64 || from > to {
            return None;
        }
        let mut value = from;
        while value <= to {
            values.insert(value as u32);
            value += step;
        }
    }
    if values.is_empty() {
        None
    } else {
        Some(values)
    }
}

fn read_range(body: &str) -> Option<(i64, i64)> {
    let mut parts = body.split('-');
    let from_text = parts.next().unwrap_or("");
    let to_text = parts.next().unwrap_or("");
    if from_text.is_empty()
        || to_text.is_empty()
        || !from_text.chars().all(|ch| ch.is_ascii_digit())
        || !to_text.chars().all(|ch| ch.is_ascii_digit())
    {
        return None;
    }
    Some((from_text.parse().ok()?, to_text.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_parsing_and_formatting_fall_back_to_defaults() {
        assert_eq!(clock_of("08:30"), (8, 30));
        assert_eq!(clock_of("23:59"), (23, 59));
        assert_eq!(clock_of("24:61"), (9, 0));
        assert_eq!(clock_of("abc"), (9, 0));
        assert_eq!(clock_of("5"), (5, 0));
        assert_eq!(clock_of(""), (9, 0));
        assert_eq!(format_clock(8, 5), "08:05");
    }

    #[test]
    fn cron_preview_covers_every_cadence() {
        assert_eq!(
            cron_of(&Recurrence::Hourly { hours: 2 }),
            "0 */2 * * *"
        );
        assert_eq!(
            cron_of(&Recurrence::Daily {
                time: "09:05".into()
            }),
            "5 9 * * *"
        );
        assert_eq!(
            cron_of(&Recurrence::Weekly {
                days: vec![7, 1, 3],
                time: "08:00".into()
            }),
            "0 8 * * 1,3,0"
        );
        assert_eq!(
            cron_of(&Recurrence::Weekly {
                days: vec![],
                time: "08:00".into()
            }),
            "0 8 * * *"
        );
        assert_eq!(
            cron_of(&Recurrence::Monthly {
                day: 15,
                time: "06:30".into()
            }),
            "30 6 15 * *"
        );
        assert_eq!(
            cron_of(&Recurrence::Cron {
                cron: "0 0 * * *".into()
            }),
            "0 0 * * *"
        );
    }

    #[test]
    fn when_input_uses_every_only_for_hourly() {
        assert_eq!(
            when_of(&Recurrence::Hourly { hours: 1 }, "UTC"),
            WhenInput::Every {
                every: "1 hour".into(),
                tz: "UTC".into()
            }
        );
        assert_eq!(
            when_of(&Recurrence::Hourly { hours: 3 }, "UTC"),
            WhenInput::Every {
                every: "3 hours".into(),
                tz: "UTC".into()
            }
        );
        assert_eq!(
            when_of(
                &Recurrence::Daily {
                    time: "09:00".into()
                },
                "Asia/Shanghai"
            ),
            WhenInput::Cron {
                cron: "0 9 * * *".into(),
                tz: "Asia/Shanghai".into()
            }
        );
    }

    #[test]
    fn merge_keeps_chosen_cadence_and_takes_inferred_details() {
        let daily = Recurrence::Daily {
            time: "09:00".into(),
        };
        let inferred_weekly = Recurrence::Weekly {
            days: vec![1, 5],
            time: "17:30".into(),
        };
        assert_eq!(
            merge_recurrence(daily.clone(), Some(&inferred_weekly)),
            Recurrence::Daily {
                time: "17:30".into()
            }
        );

        let weekly = Recurrence::Weekly {
            days: vec![1],
            time: "09:00".into(),
        };
        assert_eq!(
            merge_recurrence(weekly.clone(), Some(&inferred_weekly)),
            inferred_weekly
        );
        let inferred_daily = Recurrence::Daily {
            time: "08:00".into(),
        };
        assert_eq!(
            merge_recurrence(weekly.clone(), Some(&inferred_daily)),
            Recurrence::Weekly {
                days: vec![1],
                time: "08:00".into()
            }
        );

        let monthly = Recurrence::Monthly {
            day: 1,
            time: "09:00".into(),
        };
        assert_eq!(
            merge_recurrence(
                monthly.clone(),
                Some(&Recurrence::Monthly {
                    day: 20,
                    time: "07:15".into()
                })
            ),
            Recurrence::Monthly {
                day: 20,
                time: "07:15".into()
            }
        );
        assert_eq!(
            merge_recurrence(
                monthly.clone(),
                Some(&Recurrence::Daily {
                    time: "07:15".into()
                })
            ),
            Recurrence::Monthly {
                day: 1,
                time: "07:15".into()
            }
        );

        let hourly = Recurrence::Hourly { hours: 2 };
        assert_eq!(merge_recurrence(hourly.clone(), Some(&inferred_weekly)), hourly);
        let cron = Recurrence::Cron {
            cron: "0 9 * * *".into(),
        };
        assert_eq!(merge_recurrence(cron.clone(), Some(&inferred_weekly)), cron);
        assert_eq!(merge_recurrence(daily.clone(), None), daily);
    }

    #[test]
    fn recurrence_reads_back_daily_weekly_monthly_and_cron() {
        assert_eq!(
            recurrence_of_cron("0 9 * * *"),
            Recurrence::Daily {
                time: "09:00".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("0 0 9 * * 1-5"),
            Recurrence::Daily {
                time: "09:00".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("30 8 * * 1,3,7"),
            Recurrence::Weekly {
                days: vec![1, 3, 7],
                time: "08:30".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("30 8 * * 0"),
            Recurrence::Weekly {
                days: vec![7],
                time: "08:30".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("15 7 10 * *"),
            Recurrence::Monthly {
                day: 10,
                time: "07:15".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("0 9 1 1 *"),
            Recurrence::Cron {
                cron: "0 9 1 1 *".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("*/5 * * * *"),
            Recurrence::Cron {
                cron: "*/5 * * * *".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("0 9 * * 1 2026"),
            Recurrence::Cron {
                cron: "0 9 * * 1 2026".into()
            }
        );
        assert_eq!(
            recurrence_of_cron("0 9 * * 1,2"),
            Recurrence::Weekly {
                days: vec![1, 2],
                time: "09:00".into()
            }
        );
    }

    #[test]
    fn cron_validation_follows_field_ranges_and_steps() {
        assert!(is_valid_cron("0 9 * * 1-5"));
        assert!(is_valid_cron("*/15 0-23/2 1,15 * 0,7"));
        assert!(is_valid_cron("5 9 ? * L"));
        assert!(!is_valid_cron("0 9 * *"));
        assert!(!is_valid_cron("0 9 * * * *"));
        assert!(!is_valid_cron("60 9 * * *"));
        assert!(!is_valid_cron("0 24 * * *"));
        assert!(!is_valid_cron("0 9 0 * *"));
        assert!(!is_valid_cron("0 9 32 * *"));
        assert!(!is_valid_cron("0 9 * 13 *"));
        assert!(!is_valid_cron("0 9 * * 8"));
        assert!(!is_valid_cron("0 9 * * a"));
        assert!(!is_valid_cron("*/0 * * * *"));
        assert!(!is_valid_cron("5-1 * * * *"));
        assert!(!is_valid_cron(", * * * *"));

        let parsed = parse_cron("0 9 1-5 * 7").unwrap();
        assert!(parsed.minutes.contains(&0));
        assert!(parsed.hours.contains(&9));
        assert_eq!(parsed.days_of_month, BTreeSet::from([1, 2, 3, 4, 5]));
        assert_eq!(parsed.months, BTreeSet::from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
        assert_eq!(parsed.days_of_week, BTreeSet::from([0]));
        assert!(!parsed.any_day_of_month);
        assert!(!parsed.any_day_of_week);

        let parsed = parse_cron("* * * * *").unwrap();
        assert!(parsed.any_day_of_month && parsed.any_day_of_week);
        assert_eq!(parsed.minutes.len(), 60);
        assert_eq!(parsed.hours.len(), 24);
    }
}
