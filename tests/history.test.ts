
import { HistoryManager, HistoryEntry } from '../src/history'
import * as fs from 'fs'
import * as YAML from 'yaml'
import * as path from 'path'
import * as os from 'os'
import { describe, it, expect, beforeEach, vi, Mock } from 'vitest'

// Mock fs and path
vi.mock('fs')
vi.mock('yaml')

describe('HistoryManager', () => {
    let historyManager: HistoryManager
    const mockHistoryFile = path.join(os.homedir(), '.jarvis.history.yaml')

    beforeEach(() => {
        vi.clearAllMocks()
            // Reset private history array if possible, or just re-instantiate
            // Mock fs.existsSync to return false by default so we start empty
            ; (fs.existsSync as Mock).mockReturnValue(false)
        historyManager = new HistoryManager()
    })

    describe('constructor', () => {
        it('should load history if file exists', () => {
            ; (fs.existsSync as Mock).mockReturnValue(true)
            const mockHistory: HistoryEntry[] = [
                { command: 'ls', output: 'file1', timestamp: 123 }
            ]
                ; (fs.readFileSync as Mock).mockReturnValue(JSON.stringify(mockHistory))
                ; (YAML.parse as Mock).mockReturnValue(mockHistory)

            const manager = new HistoryManager()
            expect(manager.getEntries()).toEqual(mockHistory)
        })

        it('should handle invalid history file gracefully', () => {
            ; (fs.existsSync as Mock).mockReturnValue(true)
                ; (fs.readFileSync as Mock).mockReturnValue('invalid yaml')
                ; (YAML.parse as Mock).mockImplementation(() => { throw new Error('Parse error') })

            const manager = new HistoryManager()
            expect(manager.getEntries()).toEqual([])
        })
    })

    describe('addEntry', () => {
        it('should add a new entry', () => {
            historyManager.addEntry('echo hello')
            const entries = historyManager.getEntries()
            expect(entries.length).toBe(1)
            expect(entries[0].command).toBe('echo hello')
            expect(entries[0].output).toBe('')
            expect(entries[0].timestamp).toBeDefined()
        })

        it('should enforce history limit', () => {
            // Mock MAX_HISTORY by casting to any or just adding many entries
            for (let i = 0; i < 300; i++) {
                historyManager.addEntry(`cmd ${i}`)
            }
            const entries = historyManager.getEntries()
            expect(entries.length).toBe(256)
            expect(entries[entries.length - 1].command).toBe('cmd 299')
        })
    })

    describe('updateLastEntryOutput', () => {
        it('should update the last entry output', () => {
            historyManager.addEntry('ls')
            historyManager.updateLastEntryOutput('fi')
            historyManager.updateLastEntryOutput('le1')

            const lastEntry = historyManager.getLastEntry()
            expect(lastEntry?.output).toBe('file1')
        })

        it('should do nothing if history is empty', () => {
            historyManager.updateLastEntryOutput('output')
            expect(historyManager.getEntries().length).toBe(0)
        })
    })

    describe('saveHistory', () => {
        it('should clean up output and save to file', () => {
            historyManager.addEntry('echo test')
            historyManager.updateLastEntryOutput('  result  \n\n')

            historyManager.saveHistory()

            expect(fs.writeFileSync).toHaveBeenCalled()
            const writeCall = (fs.writeFileSync as Mock).mock.calls[0]
            expect(writeCall[0]).toBe(mockHistoryFile)

            // Check that cleanup logic was applied in the saved data
            const savedData = (YAML.stringify as Mock).mock.calls[0][0]
            expect(savedData[0].output).toBe('  result')
        })
    })
})
