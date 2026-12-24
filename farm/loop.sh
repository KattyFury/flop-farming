# One farm run after another. A failed run can cost a fee, so failures in a row pause longer: 2 minutes, doubling to 2 hours.
pause=120
while true; do
  if timeout 14400 node farm.mjs run; then pause=120; sleep 120; continue; fi
  sleep "$pause"
  if [ "$pause" -lt 7200 ]; then pause=$((pause * 2)); fi
done
