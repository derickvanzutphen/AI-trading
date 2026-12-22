set -u
rm -rf data/ideas
node backtest/study.ts 1,2,4,5,6,7 > a.log 2>&1 & a=$!
node backtest/study.ts 3,8,9,10 > b.log 2>&1 & b=$!
node backtest/probe.ts
wait $b; eb=$?; cat b.log
wait $a; ea=$?; cat a.log
node backtest/study.ts 11; ec=$?
node backtest/combine.ts; ed=$?
exit $((ea + eb + ec + ed))
