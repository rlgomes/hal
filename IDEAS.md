
* I want to record every command that jarvis passes to the underlying shell
  and the response from the shell in a ~/.jarvis/history.yaml file with the
  following metadata: date, durationMs, command, output

* part 2 of the above is that I want to use that when questions are asked about
  a previous command or osmething that was done a day ago.

* I want every jarvis shell to expose an MCP server (with some secret) so it
  can auto discover the other jarivs shells on the same network and talk between
  them to figure out who's running on which machine (hostname is enough for now).

* I want jarvis to listen to what is being done by the user and even identify
issues and save the user such as copying and pasting something nasty like so:

https://www.reddit.com/r/BlackboxAI_/comments/1r21gvt/i_just_realised_that_there_is_something_called/?share_id=cr7EtQjIIFAf5rBC3RRd-&utm_content=2&utm_medium=android_app&utm_name=androidcss&utm_source=share&utm_term=1
