set -u
du -sh data 2>/dev/null; nproc; free -g | head -2
node backtest/ideas.ts 4,5,6,7 > a.log 2>&1 & a=$!
node backtest/ideas.ts 3,8,9,10 > b.log 2>&1 & b=$!
wait $a; ea=$?; cat a.log
wait $b; eb=$?; cat b.log
node backtest/ideas.ts 11; ec=$?
du -sh data/*
exit $((ea + eb + ec))
