@echo off
rem Gemini starts this in place of its engine; see helper/src/gemini-engine.ts.
"%AISP_NODE%" "%~dp0..\dist\helper\src\index.js" --gemini-engine
