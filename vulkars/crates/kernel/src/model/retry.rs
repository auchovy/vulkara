//! 模型调用重试策略（对应 TS `ModelRetry`）。
//!
//! 通用策略按 2s 起、每档封顶 10s 的指数退避最多重试 5 次，带抖动；
//! 上游 `Retry-After` 只在 RateLimit / ProviderInternal 时生效并封顶 15 分钟；
//! 超时尝试单独封顶 3 次。One-shot 调用只重试供应商明确未执行的失败。

use crate::error::{ProviderFailure, ProviderFailureKind};

const RETRY_AFTER_MAX_MS: u64 = 15 * 60 * 1000;
const MAX_RETRIES: u32 = 5;
const MAX_TIMEOUT_RETRIES: u32 = 3;
#[allow(dead_code)] // 阶段 3+ 一次性调用（标题/摘要）使用。
const ONE_SHOT_RETRIES: u32 = 3;
const BASE_DELAY_MS: u64 = 2_000;
const MAX_DELAY_MS: u64 = 10_000;
#[allow(dead_code)] // 同上。
const NOT_SENT_CODES: [&str; 3] = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"];

/// 一次重试决策。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RetryDecision {
    /// 下一次尝试的序号（首次失败后为 2）。
    pub(crate) attempt: u32,
    pub(crate) delay_ms: u64,
    /// 是否允许重试；超时次数耗尽或不可重试时为 false。
    pub(crate) retry: bool,
}

/// 通用重试状态机；每次调用推进一次退避档位。
#[derive(Debug)]
pub(crate) struct RetryPolicy {
    retries: u32,
    timeouts: u32,
}

impl RetryPolicy {
    pub(crate) fn new() -> Self {
        Self {
            retries: 0,
            timeouts: 0,
        }
    }

    /// 基于失败详情决定是否以及多久后重试；被 `x-should-retry` 覆盖的判定优先。
    pub(crate) fn decide(&mut self, failure: &ProviderFailure) -> Option<RetryDecision> {
        self.decide_with(failure, is_retryable(failure))
    }

    fn decide_with(&mut self, failure: &ProviderFailure, allowed: bool) -> Option<RetryDecision> {
        if self.retries >= MAX_RETRIES {
            return None;
        }
        let base = BASE_DELAY_MS
            .saturating_mul(1u64 << self.retries.min(16))
            .min(MAX_DELAY_MS);
        let jittered = jitter(base, self.retries);
        let delay_ms = match retry_after_ms(failure) {
            Some(minimum) => jittered.max(minimum),
            None => jittered,
        };
        self.retries += 1;
        if matches!(
            failure.kind,
            ProviderFailureKind::Transport { timeout: true, .. }
        ) {
            self.timeouts += 1;
        }
        let retry = allowed && self.timeouts <= MAX_TIMEOUT_RETRIES;
        Some(RetryDecision {
            attempt: self.retries + 1,
            delay_ms,
            retry,
        })
    }
}

/// 仅“供应商未执行”的失败可重试的一次性调用策略。
#[allow(dead_code)] // 阶段 3+ 一次性调用（标题/摘要）使用。
#[derive(Debug)]
pub(crate) struct OneShotPolicy {
    policy: RetryPolicy,
    retries: u32,
}

#[allow(dead_code)]
impl OneShotPolicy {
    pub(crate) fn new() -> Self {
        Self {
            policy: RetryPolicy::new(),
            retries: 0,
        }
    }

    /// 返回重试前的等待毫秒数；不可重试或次数用尽返回 `None`。
    pub(crate) fn decide(&mut self, failure: &ProviderFailure) -> Option<u64> {
        let decision = self.policy.decide_with(failure, not_run(failure))?;
        if !decision.retry || self.retries >= ONE_SHOT_RETRIES {
            return None;
        }
        self.retries += 1;
        Some(decision.delay_ms)
    }
}

/// 通用可重试判定：x-should-retry 覆盖优先，其余按状态与传输失败分类。
pub(crate) fn is_retryable(failure: &ProviderFailure) -> bool {
    match &failure.kind {
        ProviderFailureKind::Status { should_retry, .. } => match should_retry {
            Some(value) => *value,
            None => match &failure.kind {
                ProviderFailureKind::Status { status, .. } => {
                    *status == 429 || (500..=599).contains(status)
                }
                _ => false,
            },
        },
        ProviderFailureKind::Transport { .. } => true,
        ProviderFailureKind::Protocol => false,
    }
}

/// 一次性调用只重试“未被执行”的失败（对应 TS `ModelRetry.notRun`）。
#[allow(dead_code)]
fn not_run(failure: &ProviderFailure) -> bool {
    match &failure.kind {
        ProviderFailureKind::Status {
            status,
            should_retry,
            ..
        } => match should_retry {
            Some(true) => true,
            Some(false) => false,
            None => *status == 429 || *status == 503 || *status == 529,
        },
        ProviderFailureKind::Transport {
            not_sent, code, ..
        } => {
            *not_sent
                || code
                    .as_deref()
                    .is_some_and(|code| NOT_SENT_CODES.contains(&code))
        }
        ProviderFailureKind::Protocol => false,
    }
}

/// RateLimit / ProviderInternal 的 `Retry-After`，封顶 15 分钟。
fn retry_after_ms(failure: &ProviderFailure) -> Option<u64> {
    match &failure.kind {
        ProviderFailureKind::Status {
            status,
            retry_after_ms,
            ..
        } if *status == 429 || (500..=599).contains(status) => retry_after_ms
            .map(|millis| millis.min(RETRY_AFTER_MAX_MS)),
        _ => None,
    }
}

/// 在 [0.8, 1.2] 区间内以 0.1% 精度抖动；用纳秒时间做轻量随机源，避免引入额外依赖。
fn jitter(delay_ms: u64, attempt: u32) -> u64 {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.subsec_nanos())
        .unwrap_or(0);
    let mut seed = u64::from(nanos) ^ (u64::from(attempt + 1).wrapping_mul(0x9E37_79B9));
    seed ^= seed << 13;
    seed ^= seed >> 7;
    seed ^= seed << 17;
    let factor = 0.8 + ((seed % 401) as f64) / 1000.0;
    (delay_ms as f64 * factor).ceil() as u64
}

#[cfg(test)]
mod tests {
    use super::{OneShotPolicy, RetryPolicy};
    use crate::error::ProviderFailure;

    fn status(status: u16, retry_after_ms: Option<u64>, should_retry: Option<bool>) -> ProviderFailure {
        ProviderFailure::status(status, retry_after_ms, should_retry, "boom")
    }

    fn transport(timeout: bool, not_sent: bool, code: Option<&str>) -> ProviderFailure {
        ProviderFailure::transport(timeout, not_sent, code.map(str::to_owned), "net")
    }

    #[test]
    fn backoff_caps_and_limits_retries() {
        let mut policy = RetryPolicy::new();
        let failure = status(503, None, None);
        let mut delays = Vec::new();
        for attempt in 2..=6 {
            let decision = policy.decide(&failure).expect("within limit");
            assert_eq!(decision.attempt, attempt);
            assert!(decision.retry);
            delays.push(decision.delay_ms);
        }
        assert!(policy.decide(&failure).is_none());
        // 2s,4s,8s,10s,10s 抖动后落在各自的 0.8–1.2 区间。
        for (delay, base) in delays.iter().zip([2000, 4000, 8000, 10000, 10000]) {
            assert!(*delay >= (base as f64 * 0.8).floor() as u64);
            assert!(*delay <= (base as f64 * 1.2).ceil() as u64);
        }
    }

    #[test]
    fn retry_after_applies_and_is_clamped() {
        let mut policy = RetryPolicy::new();
        let decision = policy.decide(&status(429, Some(60_000), None)).unwrap();
        assert_eq!(decision.delay_ms, 60_000);
        let decision = policy.decide(&status(500, Some(60 * 60 * 1000), None)).unwrap();
        assert_eq!(decision.delay_ms, 15 * 60 * 1000);
        let mut policy = RetryPolicy::new();
        let decision = policy.decide(&status(400, Some(60_000), None)).unwrap();
        assert!(decision.delay_ms < 60_000);
        assert!(!decision.retry);
    }

    #[test]
    fn x_should_retry_overrides_classification() {
        let mut policy = RetryPolicy::new();
        let decision = policy.decide(&status(400, None, Some(true))).unwrap();
        assert!(decision.retry);
        let mut policy = RetryPolicy::new();
        let decision = policy.decide(&status(503, None, Some(false))).unwrap();
        assert!(!decision.retry);
    }

    #[test]
    fn timeout_retries_stop_after_three() {
        let mut policy = RetryPolicy::new();
        let failure = transport(true, false, None);
        assert!(policy.decide(&failure).unwrap().retry);
        assert!(policy.decide(&failure).unwrap().retry);
        assert!(policy.decide(&failure).unwrap().retry);
        let fourth = policy.decide(&failure).unwrap();
        assert!(!fourth.retry);
    }

    #[test]
    fn one_shot_retries_only_not_run_failures() {
        let mut policy = OneShotPolicy::new();
        assert!(policy.decide(&transport(false, true, None)).is_some());
        assert!(policy.decide(&transport(false, false, Some("ECONNREFUSED"))).is_some());
        assert!(policy.decide(&status(503, None, None)).is_some());
        // 三次之后不再重试。
        assert!(policy.decide(&status(503, None, None)).is_none());
        // 已经执行过的失败不重试。
        let mut policy = OneShotPolicy::new();
        assert!(policy.decide(&status(500, None, None)).is_none());
        assert!(policy.decide(&transport(false, false, Some("ECONNRESET"))).is_none());
    }
}
