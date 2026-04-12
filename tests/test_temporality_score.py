import math
import sys
import types
import unittest

psycopg_stub = types.ModuleType("psycopg")
psycopg_stub.Connection = object
psycopg_stub.connect = lambda *args, **kwargs: None
rows_stub = types.ModuleType("psycopg.rows")
rows_stub.dict_row = object()
sys.modules.setdefault("psycopg", psycopg_stub)
sys.modules.setdefault("psycopg.rows", rows_stub)

from backend.algorithms.backtesting import Candle
from backend.backtesting_service import _build_recency_weight_map, _build_temporality_metrics_from_result, compute_temporality_score, exclude_test_only_year_candles
from backend.backtesting_python.backtester import BacktestResult, Trade


class TemporalityScoreTests(unittest.TestCase):
    def test_compute_temporality_score_rewards_shorter_windows(self) -> None:
        short_window_score = compute_temporality_score({
            "annualized_profit_pct": 24.0,
            "net_profit_pct": 12.0,
            "max_drawdown_pct": 6.0,
            "profit_factor": 1.8,
            "total_trades": 18,
            "period_day_count": 18,
        })
        long_window_score = compute_temporality_score({
            "annualized_profit_pct": 24.0,
            "net_profit_pct": 12.0,
            "max_drawdown_pct": 6.0,
            "profit_factor": 1.8,
            "total_trades": 18,
            "period_day_count": 72,
        })

        self.assertGreater(short_window_score, long_window_score)

    def test_compute_temporality_score_penalizes_weak_trade_quality(self) -> None:
        high_quality_score = compute_temporality_score({
            "annualized_profit_pct": 18.0,
            "net_profit_pct": 9.0,
            "max_drawdown_pct": 5.0,
            "profit_factor": 1.7,
            "total_trades": 16,
            "period_day_count": 24,
        })
        weak_score = compute_temporality_score({
            "annualized_profit_pct": 18.0,
            "net_profit_pct": -2.0,
            "max_drawdown_pct": 12.0,
            "profit_factor": 0.8,
            "total_trades": 3,
            "period_day_count": 24,
        })

        self.assertGreater(high_quality_score, weak_score)

    def test_build_temporality_metrics_adds_day_count_and_score(self) -> None:
        result = BacktestResult(
            parameters={},
            initial_capital=10_000.0,
            final_equity=11_000.0,
            net_profit=1_000.0,
            net_profit_pct=10.0,
            max_drawdown_pct=4.5,
            total_trades=10,
            winning_trades=7,
            losing_trades=3,
            win_rate_pct=70.0,
            profit_factor=1.9,
            avg_trade_pnl=100.0,
            return_over_drawdown=2.22,
            equity_curve=[],
            trades=[
                Trade(
                    side="long",
                    entry_timestamp="2025-01-10T00:00:00Z",
                    exit_timestamp="2025-01-20T00:00:00Z",
                    entry_price=100.0,
                    exit_price=110.0,
                    quantity=1.0,
                    gross_pnl=10.0,
                    net_pnl=10.0,
                    reason="target",
                )
            ],
        )

        metrics = _build_temporality_metrics_from_result(result, {
            "allowed_calendar_dates": ["01-10"],
            "take_profit_type": "date",
            "take_profit_start_month": 1,
            "take_profit_start_day": 20,
        })

        self.assertEqual(metrics["period_day_count"], 11)
        self.assertTrue(math.isfinite(metrics["annualized_profit_pct"]))
        self.assertTrue(math.isfinite(metrics["score"]))

    def test_build_temporality_metrics_can_weight_recent_years_more(self) -> None:
        result = BacktestResult(
            parameters={},
            initial_capital=10_000.0,
            final_equity=10_400.0,
            net_profit=400.0,
            net_profit_pct=4.0,
            max_drawdown_pct=3.0,
            total_trades=2,
            winning_trades=1,
            losing_trades=1,
            win_rate_pct=50.0,
            profit_factor=1.2,
            avg_trade_pnl=200.0,
            return_over_drawdown=1.33,
            equity_curve=[],
            trades=[
                Trade(
                    side="long",
                    entry_timestamp="2023-01-10T00:00:00Z",
                    exit_timestamp="2023-01-20T00:00:00Z",
                    entry_price=100.0,
                    exit_price=90.0,
                    quantity=1.0,
                    gross_pnl=-10.0,
                    net_pnl=-10.0,
                    reason="stop",
                ),
                Trade(
                    side="long",
                    entry_timestamp="2025-01-10T00:00:00Z",
                    exit_timestamp="2025-01-20T00:00:00Z",
                    entry_price=100.0,
                    exit_price=120.0,
                    quantity=1.0,
                    gross_pnl=20.0,
                    net_pnl=20.0,
                    reason="target",
                ),
            ],
        )

        simple_metrics = _build_temporality_metrics_from_result(result, {
            "allowed_calendar_dates": ["01-10"],
            "take_profit_type": "date",
            "take_profit_start_month": 1,
            "take_profit_start_day": 20,
            "weighted_average_enabled": False,
            "weighted_average_intensity": 50,
        })
        weighted_metrics = _build_temporality_metrics_from_result(result, {
            "allowed_calendar_dates": ["01-10"],
            "take_profit_type": "date",
            "take_profit_start_month": 1,
            "take_profit_start_day": 20,
            "weighted_average_enabled": True,
            "weighted_average_intensity": 100,
        })

        self.assertGreater(weighted_metrics["annualized_profit_pct"], simple_metrics["annualized_profit_pct"])

    def test_recency_weight_map_concentrates_almost_all_weight_in_last_five_years(self) -> None:
        years = list(range(2017, 2027))
        weights = _build_recency_weight_map(years, 100)
        total_weight = sum(weights.values())
        recent_weight = sum(weight for year, weight in weights.items() if year >= 2022)

        self.assertGreaterEqual(recent_weight / total_weight, 0.89)

    def test_std_dev_can_penalize_score_when_enabled(self) -> None:
        result = BacktestResult(
            parameters={},
            initial_capital=10_000.0,
            final_equity=10_200.0,
            net_profit=200.0,
            net_profit_pct=2.0,
            max_drawdown_pct=4.0,
            total_trades=3,
            winning_trades=2,
            losing_trades=1,
            win_rate_pct=66.0,
            profit_factor=1.3,
            avg_trade_pnl=66.0,
            return_over_drawdown=0.5,
            equity_curve=[],
            trades=[
                Trade(side="long", entry_timestamp="2025-01-10T00:00:00Z", exit_timestamp="2025-01-20T00:00:00Z", entry_price=100.0, exit_price=130.0, quantity=1.0, gross_pnl=30.0, net_pnl=30.0, reason="target"),
                Trade(side="long", entry_timestamp="2025-02-10T00:00:00Z", exit_timestamp="2025-02-20T00:00:00Z", entry_price=100.0, exit_price=70.0, quantity=1.0, gross_pnl=-30.0, net_pnl=-30.0, reason="stop"),
                Trade(side="long", entry_timestamp="2025-03-10T00:00:00Z", exit_timestamp="2025-03-20T00:00:00Z", entry_price=100.0, exit_price=120.0, quantity=1.0, gross_pnl=20.0, net_pnl=20.0, reason="target"),
            ],
        )

        disabled_metrics = _build_temporality_metrics_from_result(result, {
            "allowed_calendar_dates": ["01-10"],
            "take_profit_type": "date",
            "take_profit_start_month": 1,
            "take_profit_start_day": 20,
            "std_dev_score_enabled": False,
        })
        enabled_metrics = _build_temporality_metrics_from_result(result, {
            "allowed_calendar_dates": ["01-10"],
            "take_profit_type": "date",
            "take_profit_start_month": 1,
            "take_profit_start_day": 20,
            "std_dev_score_enabled": True,
        })

        self.assertGreater(disabled_metrics["standard_deviation_pct"], 0)
        self.assertLess(enabled_metrics["score"], disabled_metrics["score"])

    def test_weighted_average_also_changes_standard_deviation(self) -> None:
        result = BacktestResult(
            parameters={},
            initial_capital=10_000.0,
            final_equity=10_300.0,
            net_profit=300.0,
            net_profit_pct=3.0,
            max_drawdown_pct=4.0,
            total_trades=3,
            winning_trades=2,
            losing_trades=1,
            win_rate_pct=66.0,
            profit_factor=1.4,
            avg_trade_pnl=100.0,
            return_over_drawdown=0.75,
            equity_curve=[],
            trades=[
                Trade(side="long", entry_timestamp="2021-01-10T00:00:00Z", exit_timestamp="2021-01-20T00:00:00Z", entry_price=100.0, exit_price=70.0, quantity=1.0, gross_pnl=-30.0, net_pnl=-30.0, reason="stop"),
                Trade(side="long", entry_timestamp="2025-01-10T00:00:00Z", exit_timestamp="2025-01-20T00:00:00Z", entry_price=100.0, exit_price=130.0, quantity=1.0, gross_pnl=30.0, net_pnl=30.0, reason="target"),
                Trade(side="long", entry_timestamp="2026-01-10T00:00:00Z", exit_timestamp="2026-01-20T00:00:00Z", entry_price=100.0, exit_price=140.0, quantity=1.0, gross_pnl=40.0, net_pnl=40.0, reason="target"),
            ],
        )

        simple_metrics = _build_temporality_metrics_from_result(result, {
            "allowed_calendar_dates": ["01-10"],
            "take_profit_type": "date",
            "take_profit_start_month": 1,
            "take_profit_start_day": 20,
            "weighted_average_enabled": False,
            "weighted_average_intensity": 0,
        })
        weighted_metrics = _build_temporality_metrics_from_result(result, {
            "allowed_calendar_dates": ["01-10"],
            "take_profit_type": "date",
            "take_profit_start_month": 1,
            "take_profit_start_day": 20,
            "weighted_average_enabled": True,
            "weighted_average_intensity": 100,
        })

        self.assertNotEqual(weighted_metrics["standard_deviation_pct"], simple_metrics["standard_deviation_pct"])

    def test_exclude_test_only_year_candles_removes_2026(self) -> None:
        candles = [
            Candle(timestamp="2025-12-31T00:00:00Z", open=1.0, high=1.0, low=1.0, close=1.0, volume=1.0),
            Candle(timestamp="2026-01-01T00:00:00Z", open=1.0, high=1.0, low=1.0, close=1.0, volume=1.0),
            Candle(timestamp="2027-01-01T00:00:00Z", open=1.0, high=1.0, low=1.0, close=1.0, volume=1.0),
        ]

        filtered = exclude_test_only_year_candles(candles)

        self.assertEqual([candle.timestamp for candle in filtered], ["2025-12-31T00:00:00Z", "2027-01-01T00:00:00Z"])


if __name__ == "__main__":
    unittest.main()