set -u
du -sh data 2>/dev/null; nproc; free -g | head -2
rm -rf data/ideas
node backtest/study.ts 1,2,4,5,6,7 > a.log 2>&1 & a=$!
node backtest/study.ts 3,8,9,10 > b.log 2>&1 & b=$!
wait $a; ea=$?; cat a.log
wait $b; eb=$?; cat b.log
node backtest/study.ts 11; ec=$?
node backtest/combine.ts; ed=$?
node backtest/probe.ts
du -sh data/*
exit $((ea + eb + ec + ed))
