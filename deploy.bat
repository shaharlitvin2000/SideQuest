@echo off
color 0F
cd /d C:\Users\blitv\flash-arena
rmdir /s /q .firebase
firebase deploy
rem every HTTPS function must stay publicly invocable (a function created or re-created can come out private: 403 for the app)
node firebase\check-invoker.js